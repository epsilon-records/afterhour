import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { normalizeHandle } from '$lib/server/handles';
import { getProfileByHandle } from '$lib/server/social';
import { handleInboxHttpRequest } from '$lib/server/federationInbox';

/** Per-actor ActivityPub inbox. */
export const POST: RequestHandler = async (event) => {
	const db = await getDb();
	const profile = await getProfileByHandle(db, normalizeHandle(event.params.handle));
	if (!profile) return json({ error: 'Profile not found' }, { status: 404 });
	return await handleInboxHttpRequest(db, event, { localUserId: profile.id });
};
