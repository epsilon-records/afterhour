import { getDb } from '$lib/server/db';
import { getCounts, listFriendRequests } from '$lib/server/social';

export function load({ locals }) {
	const db = getDb();
	return {
		user: locals.user,
		counts: getCounts(db),
		pendingFriendCount: locals.user ? listFriendRequests(db, locals.user.id).incoming.length : 0
	};
}
