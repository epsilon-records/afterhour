import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { linkedHandles } from '$lib/server/identity';
import { nextPageUrl, pageParams } from '$lib/server/paging';
import {
	ACTIVITY_JSON_CONTENT_TYPE,
	federationOffResponse,
	listPublicTracks,
	serializeCollection,
	serializeTrackAudio
} from '$lib/server/federation';

export const GET: RequestHandler = async ({ url }) => {
	const off = federationOffResponse();
	if (off) return off;
	const db = await getDb();
	const artistHandle =
		url.searchParams.get('artist') || url.searchParams.get('handle') || undefined;
	const {
		items: tracks,
		next,
		total
	} = await listPublicTracks(db, { artistHandle, ...pageParams(url) });
	const linked = await linkedHandles(
		db,
		tracks.map((track) => track.artist_handle)
	);
	return json(
		serializeCollection(
			tracks.map((track) => serializeTrackAudio(track, { origin: url.origin, linked })),
			{
				id: `${url.origin}/api/v1/federation/tracks`,
				name: 'Public Afterhour tracks',
				summary: 'Public tracks as ActivityStreams Audio objects.',
				totalItems: total,
				next: nextPageUrl(url, next)
			}
		),
		{ headers: { 'content-type': ACTIVITY_JSON_CONTENT_TYPE } }
	);
};
