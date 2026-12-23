import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import {
	ACTIVITY_JSON_CONTENT_TYPE,
	listPublicTracks,
	serializeCollection,
	serializeTrackAudio
} from '$lib/server/federation';

export const GET: RequestHandler = async ({ url }) => {
	const db = await getDb();
	const artistHandle =
		url.searchParams.get('artist') || url.searchParams.get('handle') || undefined;
	const limitParam = Number(url.searchParams.get('limit') ?? 50);
	const limit = Number.isFinite(limitParam)
		? Math.min(Math.max(Math.trunc(limitParam), 1), 100)
		: 50;
	const tracks = await listPublicTracks(db, { artistHandle, limit });
	const items = tracks.map((track) => serializeTrackAudio(track, { origin: url.origin }));
	return json(
		serializeCollection(items, {
			id: `${url.origin}/api/v1/federation/tracks`,
			name: 'Public Afterhour tracks',
			summary: 'Public tracks as ActivityStreams Audio objects.'
		}),
		{ headers: { 'content-type': ACTIVITY_JSON_CONTENT_TYPE } }
	);
};
