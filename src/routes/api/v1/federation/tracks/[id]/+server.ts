import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import {
	ACTIVITY_JSON_CONTENT_TYPE,
	getPublicTrack,
	serializeTrackAudio
} from '$lib/server/federation';

export const GET: RequestHandler = async ({ params, url }) => {
	const db = await getDb();
	const track = await getPublicTrack(db, params.id);
	if (!track) return json({ error: 'Track not found' }, { status: 404 });
	return json(serializeTrackAudio(track, { origin: url.origin }), {
		headers: { 'content-type': ACTIVITY_JSON_CONTENT_TYPE }
	});
};
