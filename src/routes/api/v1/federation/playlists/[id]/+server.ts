import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { linkedHandles } from '$lib/server/identity';
import {
	ACTIVITY_JSON_CONTENT_TYPE,
	getPublicPlaylist,
	serializePlaylist
} from '$lib/server/federation';

export const GET: RequestHandler = async ({ params, url }) => {
	const db = await getDb();
	const playlist = await getPublicPlaylist(db, params.id);
	if (!playlist) return json({ error: 'Playlist not found' }, { status: 404 });
	const linked = await linkedHandles(db, [
		playlist.owner_handle,
		...(playlist.tracks ?? []).map((track) => track.artist_handle)
	]);
	return json(serializePlaylist(playlist, { origin: url.origin, linked }), {
		headers: { 'content-type': ACTIVITY_JSON_CONTENT_TYPE }
	});
};
