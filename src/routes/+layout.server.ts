import type { PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { getCounts, listFriendRequests } from '$lib/server/social';

export const load: PageServerLoad = async ({ locals }: Parameters<PageServerLoad>[0]) => {
	const db = await getDb();
	const counts = await getCounts(db);
	const pendingFriendCount = locals.user
		? (await listFriendRequests(db, locals.user.id)).incoming.length
		: 0;
	return {
		user: locals.user,
		counts,
		pendingFriendCount
	};
};
