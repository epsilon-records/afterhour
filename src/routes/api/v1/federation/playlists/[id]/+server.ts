import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import {
	ACTIVITY_JSON_CONTENT_TYPE,
	getPublicPlaylist,
	serializePlaylist
} from '$lib/server/federation';

export const GET: RequestHandler = async ({ params, url }) => {
	const db = await getDb();
	const playlist = await getPublicPlaylist(db, params.id);
	if (!playlist) return json({ error: 'Playlist not found' }, { status: 404 });
	return json(serializePlaylist(playlist, { origin: url.origin }), {
		headers: { 'content-type': ACTIVITY_JSON_CONTENT_TYPE }
	});
};
