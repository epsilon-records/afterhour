import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { recordPlay } from '$lib/server/music';

export const POST: RequestHandler = async ({ params, locals }) => {
	if (!locals.user) {
		return json({ ok: false, error: 'Sign in to record a play' }, { status: 401 });
	}
	try {
		const counted = await recordPlay(await getDb(), params.id, locals.user.id);
		return json({ ok: true, counted });
	} catch (err) {
		return json({ ok: false, error: (err as Error).message }, { status: 404 });
	}
};
