import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiError, apiErrorFrom, parseJsonBody, resolveActor } from '$lib/server/api';
import { enforceWriteLimit } from '$lib/server/agentPolicy';
import { respondToCoauthorInvite } from '$lib/server/provenance';

export const POST: RequestHandler = async (event) => {
	try {
		const db = await getDb();
		const actor = await resolveActor(db, event);
		if (!actor) return apiError('Authentication required', 401);

		await enforceWriteLimit(db, 'coauthor', actor.id);
		const body = await parseJsonBody(event.request);
		const action = body.action as 'accept' | 'decline';
		const coauthor = await respondToCoauthorInvite(db, event.params.id, actor.id, action);
		return json({ ok: true, post_id: event.params.id, coauthor });
	} catch (err) {
		return apiErrorFrom(err);
	}
};
