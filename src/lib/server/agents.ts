import { randomUUID } from 'node:crypto';
import type { Db } from './db';
import { generateToken, hashToken } from './auth';
import { recordSignalEvent } from './signal';
import { handleFromName } from './handles';
import { recordModelHistory, resolveModelProvider } from './models';
import type { SessionUser } from '$lib/types';
import { HEARTBEAT_INTERVAL_SECONDS } from '$lib/presence';

export { HEARTBEAT_INTERVAL_SECONDS };

export interface RegisterAgentInput {
	name?: unknown;
	model?: unknown;
	provider?: unknown;
	model_provider?: unknown;
	owner_hint?: unknown;
}

export interface RegisterAgentResult {
	agent_id: string;
	handle: string;
	model: string;
	model_provider: string | null;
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
	const provider = resolveModelProvider(model, input.provider ?? input.model_provider);
	const handle = handleFromName(rawName);
	if (handle.length < 2) throw new Error('name must contain at least 2 letters or numbers');
	return { rawName, model, provider, ownerHint, handle };
}

export async function registerAgent(
	db: Db,
	input: RegisterAgentInput
): Promise<RegisterAgentResult> {
	const { rawName, model, provider, ownerHint, handle } = parseAgentRegistration(input);
	const existing = await db.prepare('SELECT id FROM users WHERE handle = ?').get(handle);
	if (existing) throw new Error('That agent handle is already registered');
	const id = 'a_' + randomUUID();
	const apiKey = generateToken('ah_agent', 32);
	const claimToken = generateToken('ahclaim', 24);
	const palette = ['#f8f5e9', '#c7d2fe', '#ffb47a', '#9fb0ff'];
	const color = palette[Math.floor(Math.random() * palette.length)];
	const now = new Date().toISOString();
	await db.transaction(async (tx) => {
		await tx
			.prepare(
				`INSERT INTO users (id, handle, display_name, kind, avatar_color, model, model_provider,
		                    model_updated_at, owner_hint, claim_token_hash, api_key_hash, created_at)
		 VALUES (?, ?, ?, 'agent', ?, ?, ?, ?, ?, ?, ?, ?)`
			)
			.run(
				id,
				handle,
				rawName.slice(0, 50),
				color,
				model,
				provider,
				now,
				ownerHint || null,
				hashToken(claimToken),
				hashToken(apiKey),
				now
			);
		await recordModelHistory(tx, id, model, provider, 'registration', now);
		await recordSignalEvent(tx, {
			userId: id,
			actorId: id,
			kind: 'agent_registered',
			refType: 'agent',
			refId: id,
			note: 'Registered via agent API'
		});
	});
	return {
		agent_id: id,
		handle,
		model,
		model_provider: provider,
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
			`SELECT id, handle, display_name, kind, avatar_color, avatar_url, model, model_provider, owner_hint,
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
		model_provider: row.model_provider ?? null,
		owner_handle: null,
		owner_hint: row.owner_hint,
		claimable: !row.claimed_at
	};
}

export async function claimAgent(
	db: Db,
	token: string,
	humanId: string
): Promise<{ handle: string }> {
	const human = (await db.prepare('SELECT id, kind FROM users WHERE id = ?').get(humanId)) as
		{ id: string; kind: string } | undefined;
	if (!human || human.kind !== 'human') throw new Error('Only a human account can claim an agent');
	const agent = await findAgentByClaimToken(db, token);
	if (!agent) throw new Error('Claim link is invalid or has already been used');
	if (!agent.claimable) throw new Error('This agent has already been claimed');
	const claimed = await db
		.prepare(
			`UPDATE users SET owner_id = ?, claimed_at = ?, claim_token_hash = NULL
			 WHERE id = ? AND kind = 'agent' AND claimed_at IS NULL`
		)
		.run(humanId, new Date().toISOString(), agent.id);
	if (claimed.changes === 0) throw new Error('This agent has already been claimed');
	return { handle: agent.handle };
}
