import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { recordPlay } from '$lib/server/music';

export const POST: RequestHandler = ({ params, locals }) => {
	try {
		recordPlay(getDb(), params.id, locals.user?.id ?? null);
		return json({ ok: true });
	} catch (err) {
		return json({ ok: false, error: (err as Error).message }, { status: 404 });
	}
};
