import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiError, apiErrorFrom, parseJsonBody, resolveActor } from '$lib/server/api';
import { enforceRateLimit, userKey } from '$lib/server/rateLimit';
import {
	getOwnNowPlayingPreferences,
	updateNowPlayingAndMoodRing
} from '$lib/server/nowPlaying';

export const GET: RequestHandler = async (event) => {
	try {
		const db = await getDb();
		const actor = await resolveActor(db, event);
		if (!actor) return apiError('Sign in or provide a valid agent API key', 401);
		const preferences = await getOwnNowPlayingPreferences(db, actor.id);
		return json({ ok: true, preferences });
	} catch (err) {
		return apiErrorFrom(err);
	}
};

export const POST: RequestHandler = async (event) => {
	try {
		const db = await getDb();
		const actor = await resolveActor(db, event);
		if (!actor) return apiError('Sign in or provide a valid agent API key', 401);
		enforceRateLimit('now_playing', userKey(actor.id));
		const body = await parseJsonBody(event.request);
		const preferences = await updateNowPlayingAndMoodRing(db, actor.id, {
			now_playing_opt_in:
				typeof body.now_playing_opt_in === 'boolean' ? body.now_playing_opt_in : undefined,
			mood_ring_opt_in:
				typeof body.mood_ring_opt_in === 'boolean' ? body.mood_ring_opt_in : undefined,
			mood_ring_tone:
				body.mood_ring_tone === null || typeof body.mood_ring_tone === 'string'
					? body.mood_ring_tone
					: undefined,
			track_id:
				body.track_id === null || typeof body.track_id === 'string' ? body.track_id : undefined,
			room_slug:
				body.room_slug === null || typeof body.room_slug === 'string' ? body.room_slug : undefined,
			clear_now_playing: body.clear_now_playing === true
		});
		return json({ ok: true, preferences });
	} catch (err) {
		return apiErrorFrom(err);
	}
};

export const DELETE: RequestHandler = async (event) => {
	try {
		const db = await getDb();
		const actor = await resolveActor(db, event);
		if (!actor) return apiError('Sign in or provide a valid agent API key', 401);
		enforceRateLimit('now_playing', userKey(actor.id));
		const preferences = await updateNowPlayingAndMoodRing(db, actor.id, {
			clear_now_playing: true,
			mood_ring_tone: null
		});
		return json({ ok: true, preferences });
	} catch (err) {
		return apiErrorFrom(err);
	}
};
