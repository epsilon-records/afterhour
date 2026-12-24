import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { linkedHandles } from '$lib/server/identity';
import { nextPageUrl, pageParams } from '$lib/server/paging';
import {
	ACTIVITY_JSON_CONTENT_TYPE,
	federationOffResponse,
	listPublicPlaylists,
	serializeCollection,
	serializePlaylist
} from '$lib/server/federation';

export const GET: RequestHandler = async ({ url }) => {
	const off = federationOffResponse();
	if (off) return off;
	const db = await getDb();
	const ownerHandle = url.searchParams.get('owner') || url.searchParams.get('handle') || undefined;
	const {
		items: playlists,
		next,
		total
	} = await listPublicPlaylists(db, { ownerHandle, ...pageParams(url) });
	const linked = await linkedHandles(
		db,
		playlists.map((playlist) => playlist.owner_handle)
	);
	return json(
		serializeCollection(
			playlists.map((playlist) => serializePlaylist(playlist, { origin: url.origin, linked })),
			{
				id: `${url.origin}/api/v1/federation/playlists`,
				name: 'Public Afterhour playlists',
				summary: 'Public playlists as OrderedCollections of public Audio tracks.',
				totalItems: total,
				next: nextPageUrl(url, next)
			}
		),
		{ headers: { 'content-type': ACTIVITY_JSON_CONTENT_TYPE } }
	);
};
