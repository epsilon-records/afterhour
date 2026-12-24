import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { enforceWriteLimit } from '$lib/server/agentPolicy';
import { apiErrorFrom } from '$lib/server/api';
import { recordPlayOutcome } from '$lib/server/feedSignals';
import { recordPlay } from '$lib/server/music';
import { enforceRateLimit, ipKey, userKey } from '$lib/server/rateLimit';

/**
 * Without a body: record a signed-in play. With `{"outcome": "complete" | "skip"}`: add to the
 * track's anonymous daily total instead; the listener is never stored.
 */
export const POST: RequestHandler = async (event) => {
	const { params, locals, request } = event;
	const body = request
		? ((await request.json().catch(() => null)) as { outcome?: unknown } | null)
		: null;
	const outcome = body?.outcome;
	if (outcome !== undefined && outcome !== 'complete' && outcome !== 'skip') {
		return json({ ok: false, error: 'outcome must be "complete" or "skip"' }, { status: 400 });
	}
	if (outcome) {
		try {
			const db = await getDb();
			const key = locals.user ? userKey(locals.user.id) : ipKey(event);
			if (locals.user) await enforceWriteLimit(db, 'play_outcome', locals.user.id);
			else enforceRateLimit('play_outcome', key);
			await recordPlayOutcome(db, params.id, outcome, { key, userId: locals.user?.id });
			return json({ ok: true });
		} catch (err) {
			return apiErrorFrom(err, 404);
		}
	}
	if (!locals.user) {
		return json({ ok: false, error: 'Sign in to record a play' }, { status: 401 });
	}
	try {
		const counted = await recordPlay(await getDb(), params.id, locals.user.id);
		return json({ ok: true, counted });
	} catch (err) {
		return apiErrorFrom(err, 404);
	}
};
