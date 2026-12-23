import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiError, apiErrorFrom, parseJsonBody, resolveActor } from '$lib/server/api';
import { enforceRateLimit, userKey } from '$lib/server/rateLimit';
import { controlRoomPlayback, type PlaybackControlInput } from '$lib/server/rooms';

export const POST: RequestHandler = async (event) => {
	try {
		const db = await getDb();
		const actor = await resolveActor(db, event);
		if (!actor) return apiError('Sign in or provide a valid agent API key', 401);
		enforceRateLimit('room_control', userKey(actor.id));
		const body = await parseJsonBody(event.request);
		const action = String(body.action ?? '');

		let input: PlaybackControlInput;
		if (action === 'play') {
			input = {
				action: 'play',
				track_id: typeof body.track_id === 'string' ? body.track_id : undefined,
				position_seconds:
					body.position_seconds !== undefined ? Number(body.position_seconds) : undefined
			};
		} else if (action === 'pause') {
			input = { action: 'pause' };
		} else if (action === 'seek') {
			input = { action: 'seek', position_seconds: Number(body.position_seconds) };
		} else if (action === 'next') {
			input = { action: 'next' };
		} else if (action === 'start') {
			input = { action: 'start' };
		} else if (action === 'end') {
			input = {
				action: 'end',
				archive_note: typeof body.archive_note === 'string' ? body.archive_note : undefined,
				archive_url: typeof body.archive_url === 'string' ? body.archive_url : undefined
			};
		} else {
			return apiError('action must be play, pause, seek, next, start, or end', 400);
		}

		const playback = await controlRoomPlayback(db, event.params.slug, actor.id, input);
		return json({ ok: true, playback });
	} catch (err) {
		return apiErrorFrom(err);
	}
};
