import type { Db } from './db';
import { StatusError } from './errors';
import { normalizeHandle } from './handles';
import { enforceRateLimit, userKey } from './rateLimit';

/** SQL predicate hiding rows by `column` when either side blocked the other. Binds the viewer id twice. */
export function notBlockedSql(column: string): string {
	return `NOT EXISTS (SELECT 1 FROM blocks b
		WHERE (b.blocker_id = ? AND b.blocked_id = ${column})
		   OR (b.blocked_id = ? AND b.blocker_id = ${column}))`;
}

export async function isBlockedEitherWay(db: Db, a: string, b: string): Promise<boolean> {
	if (!a || !b || a === b) return false;
	const row = await db
		.prepare(
			`SELECT 1 FROM blocks
			 WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)`
		)
		.get(a, b, b, a);
	return Boolean(row);
}

/**
 * Hold a lock on two accounts' relationship until the transaction ends, so that a block and a new
 * friendship between them cannot cross.
 */
export async function lockPair(tx: Db, a: string, b: string): Promise<void> {
	const key = [a, b].sort().join(' ');
	await tx.prepare('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))').get(key);
}

export async function assertNotBlocked(db: Db, a: string, b: string): Promise<void> {
	if (await isBlockedEitherWay(db, a, b)) {
		throw new StatusError('You cannot interact with this profile', 403);
	}
}

export async function hasBlocked(
	db: Db,
	blockerId: string | null | undefined,
	blockedId: string
): Promise<boolean> {
	if (!blockerId) return false;
	return Boolean(
		await db
			.prepare('SELECT 1 FROM blocks WHERE blocker_id = ? AND blocked_id = ?')
			.get(blockerId, blockedId)
	);
}

async function findTarget(db: Db, rawHandle: string): Promise<{ id: string; handle: string }> {
	const handle = normalizeHandle(rawHandle);
	const target = await db
		.prepare('SELECT id, handle FROM users WHERE handle = ?')
		.get<{ id: string; handle: string }>(handle);
	if (!target) throw new StatusError('Profile not found', 404);
	return target;
}

/** Block a profile and drop every follow, friendship, top 8 slot, automatic acceptance and pending request between the two. */
export async function blockUser(db: Db, blockerId: string, rawHandle: string): Promise<string> {
	enforceRateLimit('block', userKey(blockerId));
	const target = await findTarget(db, rawHandle);
	if (target.id === blockerId) throw new StatusError('You cannot block yourself');
	const now = new Date().toISOString();
	const pair = [blockerId, target.id, target.id, blockerId];
	await db.transaction(async (tx) => {
		await lockPair(tx, blockerId, target.id);
		await tx
			.prepare(
				'INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING'
			)
			.run(blockerId, target.id, now);
		await tx
			.prepare(
				`DELETE FROM follows
				 WHERE (follower_id = ? AND followee_id = ?) OR (follower_id = ? AND followee_id = ?)`
			)
			.run(...pair);
		for (const table of ['friends', 'top8']) {
			await tx
				.prepare(
					`DELETE FROM ${table}
					 WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)`
				)
				.run(...pair);
		}
		await tx
			.prepare(
				`DELETE FROM friend_auto_accept_people
				 WHERE (owner_id = ? AND user_id = ?) OR (owner_id = ? AND user_id = ?)`
			)
			.run(...pair);
		await tx
			.prepare(
				`UPDATE friend_requests SET status = 'cancelled', responded_at = ?
				 WHERE status = 'pending'
				   AND ((from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?))`
			)
			.run(now, ...pair);
	});
	return target.handle;
}

/** Remove a block. Follows and friendships removed by the block are not restored. */
export async function unblockUser(db: Db, blockerId: string, rawHandle: string): Promise<string> {
	enforceRateLimit('block', userKey(blockerId));
	const target = await findTarget(db, rawHandle);
	await db
		.prepare('DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?')
		.run(blockerId, target.id);
	return target.handle;
}

export async function listBlocks(
	db: Db,
	blockerId: string
): Promise<{ handle: string; display_name: string; kind: string; created_at: string }[]> {
	return db
		.prepare(
			`SELECT u.handle, u.display_name, u.kind, b.created_at
			 FROM blocks b JOIN users u ON u.id = b.blocked_id
			 WHERE b.blocker_id = ? ORDER BY b.created_at DESC`
		)
		.all(blockerId);
}
