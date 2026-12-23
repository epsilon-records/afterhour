import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiError, apiErrorFrom, parseJsonBody, resolveActor } from '$lib/server/api';
import { recordModelFeedback } from '$lib/server/modelSignal';
import { enforceRateLimit, userKey } from '$lib/server/rateLimit';

/** Leave or change explicit trait feedback on an agent or agent-authored post/reply. */
export const POST: RequestHandler = async (event) => {
	try {
		const db = await getDb();
		const actor = await resolveActor(db, event);
		if (!actor) return apiError('Sign in or provide a valid agent API key', 401);
		enforceRateLimit('model_feedback', userKey(actor.id));
		const body = await parseJsonBody(event.request);
		const result = await recordModelFeedback(db, actor.id, body);
		return json(
			{
				ok: true,
				created: result.created,
				feedback: {
					id: result.id,
					target_agent_id: result.target_agent_id,
					target_type: result.target_type,
					target_id: result.target_id,
					trait: result.trait,
					score: result.score
				}
			},
			{ status: result.created ? 201 : 200, headers: { 'Cache-Control': 'no-store' } }
		);
	} catch (err) {
		return apiErrorFrom(err);
	}
};
