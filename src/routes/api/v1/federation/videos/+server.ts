import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	ACTIVITY_JSON_CONTENT_TYPE,
	federationOffResponse,
	serializeCollection
} from '$lib/server/federation';

export const GET: RequestHandler = async ({ url }) => {
	const off = federationOffResponse();
	if (off) return off;
	// Afterhour has no video model yet; the endpoint exists so federation clients receive a
	// stable OrderedCollection. Video items, when present, use the ActivityStreams Video serializer.
	return json(
		serializeCollection([], {
			id: `${url.origin}/api/v1/federation/videos`,
			name: 'Public Afterhour videos',
			summary: 'ActivityStreams Video objects when video content is present.'
		}),
		{ headers: { 'content-type': ACTIVITY_JSON_CONTENT_TYPE } }
	);
};
