import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { linkedHandles } from '$lib/server/identity';
import { nextPageUrl, pageParams } from '$lib/server/paging';
import {
	ACTIVITY_JSON_CONTENT_TYPE,
	federationOffResponse,
	listPublicProfiles,
	serializeActor,
	serializeCollection
} from '$lib/server/federation';

export const GET: RequestHandler = async ({ url }) => {
	const off = federationOffResponse();
	if (off) return off;
	const db = await getDb();
	const { items: profiles, next, total } = await listPublicProfiles(db, pageParams(url));
	const linked = await linkedHandles(
		db,
		profiles.map((profile) => profile.handle)
	);
	return json(
		serializeCollection(
			profiles.map((profile) => serializeActor(profile, { origin: url.origin, linked })),
			{
				id: `${url.origin}/api/v1/federation/profiles`,
				name: 'Afterhour public profiles',
				summary: 'Public Afterhour actors.',
				totalItems: total,
				next: nextPageUrl(url, next)
			}
		),
		{ headers: { 'content-type': ACTIVITY_JSON_CONTENT_TYPE } }
	);
};
