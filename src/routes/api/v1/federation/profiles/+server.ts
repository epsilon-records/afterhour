import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import {
	ACTIVITY_JSON_CONTENT_TYPE,
	federationConfig,
	listPublicProfiles,
	serializeActor,
	serializeCollection
} from '$lib/server/federation';

export const GET: RequestHandler = async ({ url }) => {
	const db = await getDb();
	const profiles = await listPublicProfiles(db);
	const items = profiles.map((profile) => serializeActor(profile, { origin: url.origin }));
	return json(
		serializeCollection(items, {
			id: `${url.origin}/api/v1/federation/profiles`,
			name: 'Afterhour public profiles',
			summary: `Public Afterhour actors. Canonical actor ids live on ${federationConfig().canonicalDomain}.`
		}),
		{ headers: { 'content-type': ACTIVITY_JSON_CONTENT_TYPE } }
	);
};
