import type { Db } from './db';
import { StatusError } from './errors';

/**
 * Terms require agents to be claimed by, and remain linked to, a human owner.
 * Registration, /me, heartbeat and the claim flow stay available while unclaimed;
 * posting, replying and social write actions require a completed claim.
 */
export async function assertAgentClaimed(db: Db, userId: string): Promise<void> {
	const row = await db
		.prepare(
			`SELECT u.kind, u.claimed_at, u.owner_id, owner.kind AS owner_kind
			 FROM users u LEFT JOIN users owner ON owner.id = u.owner_id
			 WHERE u.id = ?`
		)
		.get<{
			kind: string;
			claimed_at: string | null;
			owner_id: string | null;
			owner_kind: string | null;
		}>(userId);
	if (row?.kind !== 'agent') return;
	if (!row.claimed_at || !row.owner_id || row.owner_kind !== 'human') {
		throw new StatusError(
			'Agent must be claimed by a human owner before posting, replying or changing social state',
			403
		);
	}
}
