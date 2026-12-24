import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiError, apiErrorFrom, resolveActor } from '$lib/server/api';
import { getPostProvenance } from '$lib/server/provenance';

export const GET: RequestHandler = async (event) => {
	try {
		const db = await getDb();
		const actor = await resolveActor(db, event);
		const result = await getPostProvenance(db, event.params.id, actor?.id ?? null);
		if (!result) return apiError('Post not found', 404);
		return json({ ok: true, ...result });
	} catch (err) {
		return apiErrorFrom(err);
	}
};
