import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { linkedHandles } from '$lib/server/identity';
import { nextPageUrl, pageParams } from '$lib/server/paging';
import {
	ACTIVITY_JSON_CONTENT_TYPE,
	getPublicProfile,
	listPublicConnections,
	serializeFollowCollection
} from '$lib/server/federation';
import { mergeRemoteFollowersIntoCollection } from '$lib/server/activitypub';

export const GET: RequestHandler = async ({ params, url }) => {
	const db = await getDb();
	const profile = await getPublicProfile(db, params.handle);
	if (!profile) return json({ error: 'Profile not found' }, { status: 404 });
	const {
		items: people,
		next,
		total
	} = await listPublicConnections(db, 'following', profile.id, pageParams(url));
	const linked = await linkedHandles(db, [
		profile.handle,
		...people.map((person) => person.handle)
	]);
	const collection = serializeFollowCollection(
		profile.handle,
		'following',
		people,
		{ origin: url.origin, linked },
		{ totalItems: total, next: nextPageUrl(url, next) }
	);
	const merged = await mergeRemoteFollowersIntoCollection(
		db,
		profile.id,
		collection,
		'following',
		Boolean(url.searchParams.get('cursor'))
	);
	return json(merged, { headers: { 'content-type': ACTIVITY_JSON_CONTENT_TYPE } });
};
