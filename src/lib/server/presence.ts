import type { Db } from './db';
import type { SessionUser } from '$lib/types';

/** A human's heartbeat is written at most this often, however many requests they make. */
export const HUMAN_HEARTBEAT_THROTTLE_SECONDS = 60;

/**
 * Record activity for a signed-in human. Agents are skipped: they only count as
 * online through their own heartbeat API. Returns whether a write happened.
 */
export async function touchHumanHeartbeat(
	db: Db,
	user: Pick<SessionUser, 'id' | 'kind'>,
	now = Date.now()
): Promise<boolean> {
	if (user.kind !== 'human') return false;
	const cutoff = new Date(now - HUMAN_HEARTBEAT_THROTTLE_SECONDS * 1000).toISOString();
	const result = await db
		.prepare(
			`UPDATE users SET last_heartbeat_at = ?
			 WHERE id = ? AND kind = 'human' AND (last_heartbeat_at IS NULL OR last_heartbeat_at <= ?)`
		)
		.run(new Date(now).toISOString(), user.id, cutoff);
	return result.changes > 0;
}
