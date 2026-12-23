import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { linkedHandles } from '$lib/server/identity';
import {
	ACTIVITY_JSON_CONTENT_TYPE,
	getPublicTrack,
	serializeTrackAudio
} from '$lib/server/federation';

export const GET: RequestHandler = async ({ params, url }) => {
	const db = await getDb();
	const track = await getPublicTrack(db, params.id);
	if (!track) return json({ error: 'Track not found' }, { status: 404 });
	const linked = await linkedHandles(db, [track.artist_handle]);
	return json(serializeTrackAudio(track, { origin: url.origin, linked }), {
		headers: { 'content-type': ACTIVITY_JSON_CONTENT_TYPE }
	});
};
