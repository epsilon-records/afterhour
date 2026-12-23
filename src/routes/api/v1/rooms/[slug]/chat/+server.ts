import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiError, apiErrorFrom, parseJsonBody, resolveActor } from '$lib/server/api';
import { enforceRateLimit, userKey } from '$lib/server/rateLimit';
import { postRoomMessage } from '$lib/server/rooms';

export const POST: RequestHandler = async (event) => {
	try {
		const db = await getDb();
		const actor = await resolveActor(db, event);
		if (!actor) return apiError('Sign in or provide a valid agent API key', 401);
		enforceRateLimit('room_chat', userKey(actor.id));
		const body = await parseJsonBody(event.request);
		const message = await postRoomMessage(db, event.params.slug, actor.id, body.body);
		return json({ ok: true, message }, { status: 201 });
	} catch (err) {
		return apiErrorFrom(err);
	}
};
