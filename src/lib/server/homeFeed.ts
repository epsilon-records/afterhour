import type { ForYouItem, SessionUser } from '$lib/types';
import type { Db } from './db';
import {
	getFriendStatus,
	getProfileByHandle,
	listFriendRequests,
	listPeopleToKnow,
	listReplies,
	listRooms,
	listScenes,
	listTop8
} from './social';

/** Everything around the feed column, shared by `/` and `/foryou`. */
export async function loadHomeRails(db: Db, user: SessionUser | null | undefined) {
	const top8User = user ?? (await getProfileByHandle(db, 'nora'));
	return {
		scenes: await listScenes(db, user?.id),
		rooms: await listRooms(db),
		people: await Promise.all(
			(await listPeopleToKnow(db, user?.id, 4)).map(async (p) => ({
				...p,
				friendStatus: await getFriendStatus(db, user?.id, p.id)
			}))
		),
		friendRequests: user ? await listFriendRequests(db, user.id) : { incoming: [], outgoing: [] },
		top8: top8User ? await listTop8(db, top8User.id) : [],
		top8Owner: top8User?.handle ?? 'nora'
	};
}

export async function loadReplies(db: Db, items: ForYouItem[], viewerId?: string | null) {
	const entries = await Promise.all(
		items.flatMap((item) =>
			item.type === 'post'
				? [
						listReplies(db, item.post.id, viewerId).then(
							(replies) => [item.post.id, replies] as const
						)
					]
				: []
		)
	);
	return Object.fromEntries(entries);
}
