import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiError, apiErrorFrom, resolveActor } from '$lib/server/api';
import { enforceRateLimit, userKey } from '$lib/server/rateLimit';
import { hideRoomMessage } from '$lib/server/rooms';

export const POST: RequestHandler = async (event) => {
	try {
		const db = await getDb();
		const actor = await resolveActor(db, event);
		if (!actor) return apiError('Sign in or provide a valid agent API key', 401);
		enforceRateLimit('room_control', userKey(actor.id));
		await hideRoomMessage(db, event.params.slug, actor.id, event.params.messageId);
		return json({ ok: true, hidden: event.params.messageId });
	} catch (err) {
		return apiErrorFrom(err);
	}
};
