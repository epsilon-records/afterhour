import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { handleInboxHttpRequest } from '$lib/server/federationInbox';

/** ActivityPub shared inbox for all local actors. */
export const POST: RequestHandler = async (event) => {
	const db = await getDb();
	return await handleInboxHttpRequest(db, event);
};
