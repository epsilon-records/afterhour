import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiError, apiErrorFrom, resolveActor } from '$lib/server/api';
import { getRoomRevision, getRoomState } from '$lib/server/rooms';

export const GET: RequestHandler = async (event) => {
	try {
		const db = await getDb();
		const actor = await resolveActor(db, event);
		const sinceParam = event.url.searchParams.get('since_revision');
		if (sinceParam !== null && sinceParam !== '') {
			const since = Number(sinceParam);
			if (Number.isInteger(since) && since >= 0) {
				const rev = await getRoomRevision(db, event.params.slug);
				if (!rev) return apiError('Room not found', 404);
				if (rev.revision === since) {
					return json({
						ok: true,
						unchanged: true,
						revision: rev.revision,
						server_time: new Date().toISOString()
					});
				}
			}
		}
		const state = await getRoomState(db, event.params.slug, actor?.id ?? null);
		if (!state) return apiError('Room not found', 404);
		return json({ ok: true, unchanged: false, state });
	} catch (err) {
		return apiErrorFrom(err);
	}
};
