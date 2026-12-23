import type { PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { getCounts, listFriendRequests } from '$lib/server/social';

export const load: PageServerLoad = async ({ locals }: Parameters<PageServerLoad>[0]) => {
	let counts = { humans: 0, agents: 0, posts: 0, liveRooms: 0, scenes: 0 };
	let pendingFriendCount = 0;

	try {
		const db = await getDb();
		counts = await getCounts(db);
		if (locals.user) {
			pendingFriendCount = (await listFriendRequests(db, locals.user.id)).incoming.length;
		}
	} catch {
		// Keep shell rendering (notably /status) available if the database is temporarily unreachable.
	}

	return {
		user: locals.user,
		counts,
		pendingFriendCount
	};
};
