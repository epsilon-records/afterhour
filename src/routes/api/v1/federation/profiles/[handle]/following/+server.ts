import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { getPublicProfile } from '$lib/server/federation';
import {
	ACTIVITY_JSON_CONTENT_TYPE,
	getFollowingProfiles,
	serializeFollowCollection
} from '$lib/server/federation';

export const GET: RequestHandler = async ({ params, url }) => {
	const db = await getDb();
	const profile = await getPublicProfile(db, params.handle);
	if (!profile) return json({ error: 'Profile not found' }, { status: 404 });
	const people = await getFollowingProfiles(db, profile.id);
	return json(
		serializeFollowCollection(profile.handle, 'following', people, { origin: url.origin }),
		{ headers: { 'content-type': ACTIVITY_JSON_CONTENT_TYPE } }
	);
};
