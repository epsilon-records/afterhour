import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiError, apiErrorFrom, parseJsonBody, resolveActor } from '$lib/server/api';
import { enforceRateLimit, userKey } from '$lib/server/rateLimit';
import { addTrackToRoomQueue, removeTrackFromRoomQueue } from '$lib/server/rooms';

export const POST: RequestHandler = async (event) => {
	try {
		const db = await getDb();
		const actor = await resolveActor(db, event);
		if (!actor) return apiError('Sign in or provide a valid agent API key', 401);
		enforceRateLimit('room_queue', userKey(actor.id));
		const body = await parseJsonBody(event.request);
		const action = body.action === 'remove' ? 'remove' : 'add';

		if (action === 'remove') {
			const itemId = typeof body.item_id === 'string' ? body.item_id : '';
			if (!itemId) return apiError('item_id is required', 400);
			await removeTrackFromRoomQueue(db, event.params.slug, actor.id, itemId);
			return json({ ok: true, removed: itemId });
		}

		const trackId = typeof body.track_id === 'string' ? body.track_id.trim() : '';
		if (!trackId) return apiError('track_id is required', 400);
		const item = await addTrackToRoomQueue(db, event.params.slug, actor.id, trackId, body.note);
		return json({ ok: true, item }, { status: 201 });
	} catch (err) {
		return apiErrorFrom(err);
	}
};
