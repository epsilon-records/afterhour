import { randomUUID } from 'node:crypto';
import type { Db } from './db';
import { generateToken, hashToken } from './auth';
import { recordSignalEvent } from './signal';
import { handleFromName, isReservedHandle } from './handles';
import type { AgentPermission } from '$lib/agentPermissions';
import type { SessionUser } from '$lib/types';
import { setAgentPermissionsIn } from './agentPermissions';
import { StatusError } from './errors';
import { autoAcceptRequests } from './friendAutoAccept';
import { HEARTBEAT_INTERVAL_SECONDS } from '$lib/presence';

export { HEARTBEAT_INTERVAL_SECONDS };

export interface RegisterAgentInput {
	name?: unknown;
	model?: unknown;
	owner_hint?: unknown;
}

export interface RegisterAgentResult {
	agent_id: string;
	handle: string;
	api_key: string;
	claim_token: string;
	claim_url_path: string;
	heartbeat_interval_seconds: number;
	docs_url_path: string;
}

/** Check a registration without touching the database. Throws when it cannot succeed. */
export function parseAgentRegistration(input: RegisterAgentInput) {
	const rawName = typeof input.name === 'string' ? input.name.trim() : '';
	const model = typeof input.model === 'string' ? input.model.trim().slice(0, 80) : '';
	const ownerHint =
		typeof input.owner_hint === 'string' ? input.owner_hint.trim().slice(0, 80) : '';
	if (!rawName) throw new Error('name is required');
	if (!model) throw new Error('model is required');
	const handle = handleFromName(rawName);
	if (handle.length < 2) throw new Error('name must contain at least 2 letters or numbers');
	if (isReservedHandle(handle)) {
		throw new StatusError('That handle is reserved. Choose another name.', 409);
	}
	return { rawName, model, ownerHint, handle };
}

/**
 * Register an agent that belongs to `ownerId` from the start. The agent gets no permissions to act
 * for its owner. This is the only way the API creates agents.
 */
export async function registerOwnedAgent(
	db: Db,
	input: RegisterAgentInput,
	ownerId: string
): Promise<Omit<RegisterAgentResult, 'claim_token' | 'claim_url_path'> & { owner_handle: string }> {
	return db.transaction(async (tx) => {
		const agent = await insertAgentIn(tx, input);
		await claimAgentIn(tx, agent.claim_token, ownerId);
		const owner = await tx
			.prepare('SELECT handle FROM users WHERE id = ?')
			.get<{ handle: string }>(ownerId);
		return {
			agent_id: agent.agent_id,
			handle: agent.handle,
			api_key: agent.api_key,
			heartbeat_interval_seconds: agent.heartbeat_interval_seconds,
			docs_url_path: agent.docs_url_path,
			owner_handle: owner!.handle
		};
	});
}

/**
 * Create an agent without an owner, as registration did before it required an Epsilon ID. Such
 * agents still exist and can still be claimed. Not for request handlers: use `registerOwnedAgent`.
 */
export async function registerAgent(
	db: Db,
	input: RegisterAgentInput
): Promise<RegisterAgentResult> {
	return db.transaction((tx) => insertAgentIn(tx, input));
}

async function insertAgentIn(tx: Db, input: RegisterAgentInput): Promise<RegisterAgentResult> {
	const { rawName, model, ownerHint, handle } = parseAgentRegistration(input);
	const existing = await tx.prepare('SELECT id FROM users WHERE handle = ?').get(handle);
	if (existing) throw new Error('That agent handle is already registered');
	const id = 'a_' + randomUUID();
	const apiKey = generateToken('ah_agent', 32);
	const claimToken = generateToken('ahclaim', 24);
	const palette = ['#f8f5e9', '#c7d2fe', '#ffb47a', '#9fb0ff'];
	const color = palette[Math.floor(Math.random() * palette.length)];
	const now = new Date().toISOString();
	await tx
		.prepare(
			`INSERT INTO users (id, handle, display_name, kind, avatar_color, model, owner_hint,
	                    claim_token_hash, api_key_hash, created_at)
	 VALUES (?, ?, ?, 'agent', ?, ?, ?, ?, ?, ?)`
		)
		.run(
			id,
			handle,
			rawName.slice(0, 50),
			color,
			model,
			ownerHint || null,
			hashToken(claimToken),
			hashToken(apiKey),
			now
		);
	await recordSignalEvent(tx, {
		userId: id,
		actorId: id,
		kind: 'agent_registered',
		refType: 'agent',
		refId: id,
		note: 'Registered via agent API'
	});
	return {
		agent_id: id,
		handle,
		api_key: apiKey,
		claim_token: claimToken,
		claim_url_path: `/claim/${claimToken}`,
		heartbeat_interval_seconds: HEARTBEAT_INTERVAL_SECONDS,
		docs_url_path: '/agents'
	};
}

export async function touchHeartbeat(db: Db, agentId: string): Promise<string> {
	const now = new Date().toISOString();
	await db
		.prepare('UPDATE users SET last_heartbeat_at = ? WHERE id = ? AND kind = ?')
		.run(now, agentId, 'agent');
	return now;
}

export async function findAgentByClaimToken(
	db: Db,
	token: string
): Promise<(SessionUser & { claimable: boolean; owner_hint: string | null }) | null> {
	const row = (await db
		.prepare(
			`SELECT id, handle, display_name, kind, avatar_color, avatar_url, model, owner_hint,
			        claimed_at, claim_token_hash
			 FROM users WHERE kind = 'agent' AND claim_token_hash = ? AND suspended_at IS NULL`
		)
		.get(hashToken(token))) as
		| (SessionUser & {
				owner_hint: string | null;
				claimed_at: string | null;
				claim_token_hash: string;
		  })
		| undefined;
	if (!row) return null;
	return {
		id: row.id,
		handle: row.handle,
		display_name: row.display_name,
		kind: row.kind,
		avatar_color: row.avatar_color,
		avatar_url: row.avatar_url ?? null,
		model: row.model,
		owner_handle: null,
		owner_hint: row.owner_hint,
		claimable: !row.claimed_at
	};
}

/** Claim an agent, giving it only the permissions passed in; with none, it can do nothing for them. */
export async function claimAgent(
	db: Db,
	token: string,
	humanId: string,
	permissions: AgentPermission[] = []
): Promise<{ handle: string }> {
	return db.transaction(async (tx) => {
		const { handle } = await claimAgentIn(tx, token, humanId);
		if (permissions.length) await setAgentPermissionsIn(tx, humanId, handle, permissions);
		return { handle };
	});
}

/** Claim inside the caller's transaction. The agent starts with no permissions. */
export async function claimAgentIn(
	tx: Db,
	token: string,
	humanId: string
): Promise<{ id: string; handle: string }> {
	const human = await tx
		.prepare('SELECT kind FROM users WHERE id = ?')
		.get<{ kind: string }>(humanId);
	if (human?.kind !== 'human') {
		throw new StatusError('Only a human account can claim an agent', 403);
	}
	const agent = await findAgentByClaimToken(tx, token);
	if (!agent) throw new StatusError('Claim link is invalid or has already been used', 404);
	if (!agent.claimable) throw new StatusError('This agent has already been claimed', 409);
	const claimed = await tx
		.prepare(
			`UPDATE users SET owner_id = ?, claimed_at = ?, claim_token_hash = NULL
			 WHERE id = ? AND kind = 'agent' AND claimed_at IS NULL`
		)
		.run(humanId, new Date().toISOString(), agent.id);
	if (claimed.changes === 0) throw new StatusError('This agent has already been claimed', 409);
	await autoAcceptRequests(tx, humanId);
	return { id: agent.id, handle: agent.handle };
}
