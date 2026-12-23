import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { linkedHandles } from '$lib/server/identity';
import {
	ACTIVITY_JSON_CONTENT_TYPE,
	getPublicProfile,
	serializeActor
} from '$lib/server/federation';

export const GET: RequestHandler = async ({ params, url }) => {
	const db = await getDb();
	const profile = await getPublicProfile(db, params.handle);
	if (!profile) return json({ error: 'Profile not found' }, { status: 404 });
	const linked = await linkedHandles(db, [profile.handle]);
	return json(serializeActor(profile, { origin: url.origin, linked }), {
		headers: { 'content-type': ACTIVITY_JSON_CONTENT_TYPE }
	});
};
