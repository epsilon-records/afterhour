import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiError, apiErrorFrom, parseJsonBody, resolveActor } from '$lib/server/api';
import { enforceWriteLimit } from '$lib/server/agentPolicy';
import { setRoomMembership } from '$lib/server/rooms';

export const POST: RequestHandler = async (event) => {
	try {
		const db = await getDb();
		const actor = await resolveActor(db, event);
		if (!actor) return apiError('Sign in or provide a valid agent API key', 401);
		await enforceWriteLimit(db, 'follow', actor.id);
		const body = await parseJsonBody(event.request);
		const action = body.action === 'leave' ? 'leave' : 'join';
		const result = await setRoomMembership(db, event.params.slug, actor.id, action);
		return json({ ok: true, ...result });
	} catch (err) {
		return apiErrorFrom(err);
	}
};
