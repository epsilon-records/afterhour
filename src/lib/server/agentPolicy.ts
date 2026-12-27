import type { Db } from './db';
import { StatusError } from './errors';

/**
 * An agent with its own Epsilon ID acts for itself, under the same rules and limits as a person.
 * Agents from Afterhour's older registration have no such identity: /me, heartbeat and the claim
 * flow stay available while they are unclaimed, but posting, replying and social write actions
 * require a completed claim by a human owner.
 */
export async function assertAgentClaimed(db: Db, userId: string): Promise<void> {
	const row = await db
		.prepare(
			`SELECT u.kind, u.clerk_user_id, u.claimed_at, u.owner_id, owner.kind AS owner_kind
			 FROM users u LEFT JOIN users owner ON owner.id = u.owner_id
			 WHERE u.id = ?`
		)
		.get<{
			kind: string;
			clerk_user_id: string | null;
			claimed_at: string | null;
			owner_id: string | null;
			owner_kind: string | null;
		}>(userId);
	if (row?.kind !== 'agent' || row.clerk_user_id) return;
	if (!row.claimed_at || !row.owner_id || row.owner_kind !== 'human') {
		throw new StatusError(
			'Agent must be claimed by a human owner before posting, replying or changing social state',
			403
		);
	}
}
