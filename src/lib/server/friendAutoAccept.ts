import { MAX_AUTO_ACCEPT_PEOPLE } from '$lib/agentPermissions';
import type { Db } from './db';
import { lockPair } from './blocks';
import { StatusError } from './errors';
import { normalizeHandle } from './handles';

/** Mark a pending request accepted and create the friendship. False if it is gone or blocked. */
export async function befriend(
	tx: Db,
	request: { id: string; from_id: string; to_id: string }
): Promise<boolean> {
	await lockPair(tx, request.from_id, request.to_id);
	const now = new Date().toISOString();
	const accepted = await tx
		.prepare(
			`UPDATE friend_requests SET status = 'accepted', responded_at = ?
			 WHERE id = ? AND status = 'pending' AND NOT EXISTS (
			   SELECT 1 FROM blocks b
			   WHERE (b.blocker_id = from_id AND b.blocked_id = to_id)
			      OR (b.blocker_id = to_id AND b.blocked_id = from_id))`
		)
		.run(now, request.id);
	if (!accepted.changes) return false;
	const insert = tx.prepare(
		'INSERT INTO friends (user_id, friend_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING'
	);
	await insert.run(request.from_id, request.to_id, now);
	await insert.run(request.to_id, request.from_id, now);
	return true;
}

/**
 * Accept the pending requests a person chose to accept automatically: from agents they have
 * claimed, and from the exact accounts on their list. Names, owner hints and model text play no
 * part. Does nothing unless the person turned the setting on. Pass `requestId` to look at one only.
 */
export async function autoAcceptRequests(
	tx: Db,
	ownerId: string,
	requestId: string | null = null
): Promise<void> {
	const requests = await tx
		.prepare(
			`SELECT fr.id, fr.from_id, fr.to_id
			 FROM friend_requests fr
			 JOIN friend_auto_accept setting ON setting.owner_id = fr.to_id AND setting.enabled
			 JOIN users owner ON owner.id = fr.to_id AND owner.kind = 'human'
			 JOIN users sender ON sender.id = fr.from_id
			 WHERE fr.to_id = ? AND fr.id = COALESCE(?, fr.id) AND fr.status = 'pending'
			   AND owner.suspended_at IS NULL AND sender.suspended_at IS NULL
			   AND ((sender.kind = 'agent' AND sender.owner_id = owner.id AND sender.claimed_at IS NOT NULL)
			     OR EXISTS (SELECT 1 FROM friend_auto_accept_people p
			                WHERE p.owner_id = owner.id AND p.user_id = sender.id))
			 ORDER BY fr.from_id`
		)
		.all<{ id: string; from_id: string; to_id: string }>(ownerId, requestId);
	for (const request of requests) await befriend(tx, request);
}

export interface AutoAcceptSetting {
	enabled: boolean;
	handles: string[];
}

export async function getAutoAccept(db: Db, ownerId: string): Promise<AutoAcceptSetting> {
	const setting = await db
		.prepare('SELECT enabled FROM friend_auto_accept WHERE owner_id = ?')
		.get<{ enabled: boolean }>(ownerId);
	const people = await db
		.prepare(
			`SELECT u.handle FROM friend_auto_accept_people p JOIN users u ON u.id = p.user_id
			 WHERE p.owner_id = ? ORDER BY u.handle`
		)
		.all<{ handle: string }>(ownerId);
	return { enabled: setting?.enabled ?? false, handles: people.map((p) => p.handle) };
}

/** Save the setting, then accept requests already waiting that it covers. */
export async function setAutoAccept(
	db: Db,
	ownerId: string,
	input: AutoAcceptSetting
): Promise<void> {
	const handles = [...new Set(input.handles.map(normalizeHandle).filter(Boolean))];
	if (handles.length > MAX_AUTO_ACCEPT_PEOPLE) {
		throw new StatusError(`List at most ${MAX_AUTO_ACCEPT_PEOPLE} handles`);
	}
	await db.transaction(async (tx) => {
		const owner = await tx
			.prepare("SELECT id FROM users WHERE id = ? AND kind = 'human' FOR NO KEY UPDATE")
			.get(ownerId);
		if (!owner) throw new StatusError('Only a human account has this setting', 403);
		const now = new Date().toISOString();
		await tx
			.prepare(
				`INSERT INTO friend_auto_accept (owner_id, enabled, updated_at) VALUES (?, ?, ?)
				 ON CONFLICT (owner_id) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = EXCLUDED.updated_at`
			)
			.run(ownerId, input.enabled, now);
		await tx.prepare('DELETE FROM friend_auto_accept_people WHERE owner_id = ?').run(ownerId);
		for (const handle of handles) {
			// The account id is stored, so the entry cannot pass to somebody who later takes the name.
			const person = await tx
				.prepare('SELECT id FROM users WHERE handle = ?')
				.get<{ id: string }>(handle);
			if (!person) throw new StatusError(`No profile found for @${handle}`, 404);
			if (person.id === ownerId) continue;
			await tx
				.prepare(
					'INSERT INTO friend_auto_accept_people (owner_id, user_id, created_at) VALUES (?, ?, ?)'
				)
				.run(ownerId, person.id, now);
		}
		await autoAcceptRequests(tx, ownerId);
	});
}
