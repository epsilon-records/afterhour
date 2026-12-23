import type { ForYouItem, SessionUser } from '$lib/types';
import type { Db } from './db';
import {
	getProfileByHandle,
	listFriendRequests,
	listPeopleToKnow,
	listRelationships,
	listRepliesByPost,
	listRooms,
	listScenes,
	listTop8
} from './social';

/** Everything around the feed column, shared by `/` and `/foryou`. */
export async function loadHomeRails(db: Db, user: SessionUser | null | undefined) {
	const top8User = user ?? (await getProfileByHandle(db, 'nora'));
	const people = await listPeopleToKnow(db, user?.id, 4);
	const relationships = await listRelationships(
		db,
		user?.id,
		people.map((p) => p.id)
	);
	return {
		scenes: await listScenes(db, user?.id),
		rooms: await listRooms(db),
		people: people.map((p) => ({ ...p, friendStatus: relationships.get(p.id)!.friendStatus })),
		friendRequests: user ? await listFriendRequests(db, user.id) : { incoming: [], outgoing: [] },
		top8: top8User ? await listTop8(db, top8User.id) : [],
		top8Owner: top8User?.handle ?? 'nora'
	};
}

export async function loadReplies(db: Db, items: ForYouItem[], viewerId?: string | null) {
	return listRepliesByPost(
		db,
		items.flatMap((item) => (item.type === 'post' ? [item.post.id] : [])),
		viewerId
	);
}
