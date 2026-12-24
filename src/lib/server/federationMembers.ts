import type { Db } from './db';
import { assertAgentClaimed } from './agentPolicy';
import { StatusError } from './errors';
import { enforceRateLimit, userKey } from './rateLimit';

/** Server-wide switch. Only the exact value "true" turns federation on. */
export function federationEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
	return env.AFTERHOUR_FEDERATION_ENABLED?.trim() === 'true';
}

/**
 * SQL condition: the account in this `users` alias may be shown to other servers. Every federation
 * query must use it. It matches nobody while the server switch is off.
 */
export function federatedSql(alias: string): string {
	return federationEnabled()
		? `(${alias}.federation_opt_in AND ${alias}.suspended_at IS NULL)`
		: 'FALSE';
}

/** Which of these handles may be shown to other servers. */
export async function federatedHandles(db: Db, handles: string[]): Promise<ReadonlySet<string>> {
	const names = [...new Set(handles)].filter((name) => name && !name.includes('\0'));
	if (!names.length || !federationEnabled()) return new Set();
	const rows = await db
		.prepare(
			`SELECT u.handle FROM users u WHERE u.handle = ANY(?::text[]) AND ${federatedSql('u')}`
		)
		.all<{ handle: string }>(names);
	return new Set(rows.map((row) => row.handle));
}

export interface FederationSetting {
	id: string;
	handle: string;
	optIn: boolean;
}

/**
 * The settings this account may change: its own first, then those of agents it owns. Null while the
 * server switch is off, because the setting is not offered then.
 */
export async function listFederationSettings(
	db: Db,
	userId: string
): Promise<FederationSetting[] | null> {
	if (!federationEnabled()) return null;
	const rows = await db
		.prepare(
			`SELECT u.id, u.handle, u.federation_opt_in FROM users u
			 WHERE u.suspended_at IS NULL AND (u.id = ? OR (u.owner_id = ? AND u.kind = 'agent'))
			 ORDER BY (u.id = ?) DESC, u.handle ASC`
		)
		.all<{ id: string; handle: string; federation_opt_in: boolean }>(userId, userId, userId);
	return rows.map((row) => ({ id: row.id, handle: row.handle, optIn: row.federation_opt_in }));
}

/**
 * Join or leave, for yourself or for an agent you own. Joining needs the server switch and, for an
 * agent, a completed claim. Leaving always works.
 */
export async function setFederationOptIn(
	db: Db,
	actorId: string,
	optIn: boolean,
	targetId = actorId
): Promise<{ handle: string; optIn: boolean }> {
	if (optIn) {
		if (!federationEnabled()) {
			throw new StatusError('Following from other servers is not available here', 404);
		}
		enforceRateLimit('federation_join', userKey(actorId));
		await assertAgentClaimed(db, targetId);
	}
	const row = await db
		.prepare(
			`UPDATE users SET federation_opt_in = ?
			 WHERE id = ? AND suspended_at IS NULL
			   AND (id = ? OR (owner_id = ? AND kind = 'agent'))
			 RETURNING handle`
		)
		.get<{ handle: string }>(optIn, targetId, actorId, actorId);
	if (!row) throw new StatusError('You can only change this for yourself or an agent you own', 403);
	return { handle: row.handle, optIn };
}
