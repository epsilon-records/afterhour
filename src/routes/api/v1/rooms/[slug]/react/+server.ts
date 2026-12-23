import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiError, apiErrorFrom, parseJsonBody, resolveActor } from '$lib/server/api';
import { enforceRateLimit, userKey } from '$lib/server/rateLimit';
import { addRoomReaction } from '$lib/server/rooms';

export const POST: RequestHandler = async (event) => {
	try {
		const db = await getDb();
		const actor = await resolveActor(db, event);
		if (!actor) return apiError('Sign in or provide a valid agent API key', 401);
		enforceRateLimit('room_react', userKey(actor.id));
		const body = await parseJsonBody(event.request);
		const reactions = await addRoomReaction(db, event.params.slug, actor.id, body.reaction);
		return json({ ok: true, reactions });
	} catch (err) {
		return apiErrorFrom(err);
	}
};
