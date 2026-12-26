import { randomUUID } from 'node:crypto';
import { json } from '@sveltejs/kit';
import { AGENT_PERMISSIONS, isAgentPermission, type AgentPermission } from '$lib/agentPermissions';
import { apiError, apiErrorFrom, parseJsonBody } from './api';
import { bearerTokenHash } from './auth';
import { getDb, type Db } from './db';
import { StatusError } from './errors';
import { normalizeHandle } from './handles';
import { enforceRateLimit, userKey, type RateLimitAction } from './rateLimit';

type PermissionEvent = 'granted' | 'removed' | 'used';

async function recordEvent(
	tx: Db,
	entry: {
		agentId: string;
		ownerId: string;
		permission: AgentPermission;
		event: PermissionEvent;
		action?: string;
		targetId?: string | null;
	}
): Promise<void> {
	await tx
		.prepare(
			`INSERT INTO agent_permission_events
			   (id, agent_id, owner_id, permission, event, action, target_id, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
		)
		.run(
			'ape_' + randomUUID(),
			entry.agentId,
			entry.ownerId,
			entry.permission,
			entry.event,
			entry.action ?? null,
			entry.targetId ?? null,
			new Date().toISOString()
		);
}

export function parsePermissions(values: unknown[]): AgentPermission[] {
	const unknown = values.find((value) => !isAgentPermission(value));
	if (unknown !== undefined) throw new StatusError('Unknown permission');
	return AGENT_PERMISSIONS.filter((permission) => values.includes(permission));
}

/**
 * Make `permissions` the full set this owner gives this agent. Only call it with the id of a
 * signed-in person: no API route reaches it, so an agent key can never change a permission.
 */
export async function setAgentPermissionsIn(
	tx: Db,
	ownerId: string,
	agentHandle: string,
	permissions: AgentPermission[]
): Promise<void> {
	const agent = await tx
		.prepare(
			`SELECT agent.id FROM users agent JOIN users owner ON owner.id = agent.owner_id
			 WHERE agent.handle = ? AND agent.kind = 'agent' AND agent.claimed_at IS NOT NULL
			   AND owner.id = ? AND owner.kind = 'human'
			 FOR NO KEY UPDATE OF agent`
		)
		.get<{ id: string }>(normalizeHandle(agentHandle), ownerId);
	if (!agent) throw new StatusError('You can only change permissions for an agent you own', 403);
	const current = new Set(
		(
			await tx
				.prepare('SELECT permission FROM agent_permissions WHERE agent_id = ? AND owner_id = ?')
				.all<{ permission: AgentPermission }>(agent.id, ownerId)
		).map((row) => row.permission)
	);
	for (const permission of AGENT_PERMISSIONS) {
		const wanted = permissions.includes(permission);
		if (wanted === current.has(permission)) continue;
		if (wanted) {
			await tx
				.prepare(
					`INSERT INTO agent_permissions (agent_id, owner_id, permission, granted_at)
					 VALUES (?, ?, ?, ?)`
				)
				.run(agent.id, ownerId, permission, new Date().toISOString());
		} else {
			await tx
				.prepare(
					'DELETE FROM agent_permissions WHERE agent_id = ? AND owner_id = ? AND permission = ?'
				)
				.run(agent.id, ownerId, permission);
		}
		await recordEvent(tx, {
			agentId: agent.id,
			ownerId,
			permission,
			event: wanted ? 'granted' : 'removed'
		});
	}
}

export async function setAgentPermissions(
	db: Db,
	ownerId: string,
	agentHandle: string,
	permissions: AgentPermission[]
): Promise<void> {
	await db.transaction((tx) => setAgentPermissionsIn(tx, ownerId, agentHandle, permissions));
}

export interface OwnedAgent {
	handle: string;
	display_name: string;
	suspended: boolean;
	permissions: { permission: AgentPermission; granted_at: string; last_used_at: string | null }[];
}

export async function listOwnedAgents(db: Db, ownerId: string): Promise<OwnedAgent[]> {
	const agents = await db
		.prepare(
			`SELECT id, handle, display_name, suspended_at IS NOT NULL AS suspended FROM users
			 WHERE owner_id = ? AND kind = 'agent' AND claimed_at IS NOT NULL ORDER BY handle`
		)
		.all<{ id: string; handle: string; display_name: string; suspended: boolean }>(ownerId);
	const grants = await db
		.prepare(
			`SELECT agent_id, permission, granted_at, last_used_at
			 FROM agent_permissions WHERE owner_id = ?`
		)
		.all<OwnedAgent['permissions'][number] & { agent_id: string }>(ownerId);
	return agents.map(({ id, ...agent }) => ({
		...agent,
		permissions: grants
			.filter((grant) => grant.agent_id === id)
			.map(({ agent_id: _, ...grant }) => grant)
	}));
}

export interface PermissionEventView {
	id: string;
	agent_handle: string;
	permission: AgentPermission;
	event: PermissionEvent;
	action: string | null;
	target_handle: string | null;
	created_at: string;
}

export async function listPermissionEvents(
	db: Db,
	ownerId: string,
	limit = 20
): Promise<PermissionEventView[]> {
	return db
		.prepare(
			`SELECT e.id, agent.handle AS agent_handle, e.permission, e.event, e.action,
			        target.handle AS target_handle, e.created_at
			 FROM agent_permission_events e
			 JOIN users agent ON agent.id = e.agent_id
			 LEFT JOIN users target ON target.id = e.target_id
			 WHERE e.owner_id = ? ORDER BY e.created_at DESC, e.id DESC LIMIT ?`
		)
		.all<PermissionEventView>(ownerId, limit);
}

export interface OwnerContext {
	tx: Db;
	ownerId: string;
	ownerHandle: string;
	agentId: string;
	/** The JSON body; empty for GET. */
	body: Record<string, unknown>;
}

export interface OwnerActionResult {
	response: Record<string, unknown>;
	/** What changed, for the owner's activity list. Leave out for reads. */
	used?: { action: string; targetId?: string | null };
}

/**
 * Run a request made with an agent key on its owner's account.
 *
 * The permission row and both accounts stay locked until the action commits. A removal, suspension
 * or change that commits first is therefore seen here, and one that comes later waits its turn.
 */
export async function actForOwner(
	request: Request,
	permission: AgentPermission,
	limit: RateLimitAction,
	action: (context: OwnerContext) => Promise<OwnerActionResult>
): Promise<Response> {
	try {
		const db = await getDb();
		const keyHash = bearerTokenHash(request.headers.get('authorization'));
		const agent = keyHash
			? await db
					.prepare("SELECT id, suspended_at FROM users WHERE api_key_hash = ? AND kind = 'agent'")
					.get<{ id: string; suspended_at: string | null }>(keyHash)
			: undefined;
		if (!agent) throw new StatusError('Invalid or missing agent API key', 401);
		enforceRateLimit(limit, userKey(agent.id));
		if (agent.suspended_at) throw new StatusError('This agent is suspended', 403);
		// Read before the transaction, so that a slow sender cannot hold locks. A bad body is only
		// reported to agents that have the permission.
		const input =
			request.method === 'GET' ? {} : await parseJsonBody(request).catch((err: Error) => err);
		const response = await db.transaction(async (tx) => {
			const grant = await tx
				.prepare(
					`SELECT owner.id AS owner_id, owner.handle AS owner_handle
					 FROM agent_permissions g
					 JOIN users agent ON agent.id = g.agent_id
					 JOIN users owner ON owner.id = g.owner_id
					 WHERE g.agent_id = ? AND g.permission = ?
					   AND agent.owner_id = g.owner_id AND agent.claimed_at IS NOT NULL
					   AND agent.suspended_at IS NULL
					   AND owner.kind = 'human' AND owner.suspended_at IS NULL
					 FOR UPDATE OF g FOR NO KEY UPDATE OF owner FOR SHARE OF agent`
				)
				.get<{ owner_id: string; owner_handle: string }>(agent.id, permission);
			if (!grant) {
				throw new StatusError(
					`This agent's owner has not turned on the "${permission}" permission`,
					403
				);
			}
			if (input instanceof Error) throw input;
			const result = await action({
				tx,
				ownerId: grant.owner_id,
				ownerHandle: grant.owner_handle,
				agentId: agent.id,
				body: input
			});
			await tx
				.prepare(
					`UPDATE agent_permissions SET last_used_at = ?
					 WHERE agent_id = ? AND owner_id = ? AND permission = ?`
				)
				.run(new Date().toISOString(), agent.id, grant.owner_id, permission);
			if (result.used) {
				await recordEvent(tx, {
					agentId: agent.id,
					ownerId: grant.owner_id,
					permission,
					event: 'used',
					action: result.used.action,
					targetId: result.used.targetId
				});
			}
			return { ok: true, owner: `@${grant.owner_handle}`, ...result.response };
		});
		return json(response, { headers: { 'Cache-Control': 'no-store' } });
	} catch (err) {
		// Database and network errors carry a code; their text is not for callers.
		if (err && typeof err === 'object' && 'code' in err) {
			return apiError('Something went wrong; try again', 500);
		}
		return apiErrorFrom(err);
	}
}
