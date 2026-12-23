import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiErrorFrom } from '$lib/server/api';
import { recordPlay } from '$lib/server/music';
import { ipKey } from '$lib/server/rateLimit';

/** Report a play. `counted` is false when this listener was already counted recently. */
export const POST: RequestHandler = async (event) => {
	const { params, locals } = event;
	try {
		const counted = await recordPlay(await getDb(), params.id, locals.user?.id, ipKey(event));
		return json({ ok: true, counted });
	} catch (err) {
		return apiErrorFrom(err, 404);
	}
};
