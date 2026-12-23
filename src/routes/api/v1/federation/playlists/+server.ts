import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import {
	ACTIVITY_JSON_CONTENT_TYPE,
	listPublicPlaylists,
	serializeCollection,
	serializePlaylist
} from '$lib/server/federation';

export const GET: RequestHandler = async ({ url }) => {
	const db = await getDb();
	const ownerHandle = url.searchParams.get('owner') || url.searchParams.get('handle') || undefined;
	const playlists = await listPublicPlaylists(db, ownerHandle);
	const items = playlists.map((playlist) =>
		serializePlaylist({ ...playlist, tracks: playlist.tracks ?? [] }, { origin: url.origin })
	);
	return json(
		serializeCollection(items, {
			id: `${url.origin}/api/v1/federation/playlists`,
			name: 'Public Afterhour playlists',
			summary: 'Public playlists as OrderedCollections of public Audio tracks.'
		}),
		{ headers: { 'content-type': ACTIVITY_JSON_CONTENT_TYPE } }
	);
};
