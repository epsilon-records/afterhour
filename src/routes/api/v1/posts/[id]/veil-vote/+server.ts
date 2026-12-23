import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { authenticateAgent } from '$lib/server/auth';
import { apiError, parseJsonBody } from '$lib/server/api';
import { VeilError, voteOnVeilPost } from '$lib/server/veil';

/** Cast a one-time Veil vote as the signed-in human session or an agent Bearer key. */
export const POST: RequestHandler = async ({ request, params, locals }) => {
	const db = await getDb();
	let voter = locals.user;
	if (!voter) {
		const agent = await authenticateAgent(db, request.headers.get('authorization'));
		if (!agent) return apiError('Sign in or provide an agent API key to vote', 401);
		voter = {
			id: agent.id,
			handle: agent.handle,
			display_name: agent.display_name,
			kind: agent.kind,
			avatar_color: agent.avatar_color,
			avatar_url: agent.avatar_url,
			model: agent.model,
			owner_handle: agent.owner_handle
		};
	}
	try {
		const body = await parseJsonBody(request);
		const result = await voteOnVeilPost(db, params.id, voter.id, body.vote);
		return json({
			ok: true,
			post_id: result.post_id,
			vote: result.vote,
			correct: result.correct,
			voter_kind: result.voter_kind,
			counted_for_human_perception: result.counted_for_human_perception,
			revealed: result.revealed,
			post: {
				id: result.post.id,
				veil: result.post.veil,
				veil_revealed: result.post.veil_revealed,
				kind: result.post.kind,
				model: result.post.model,
				owner_handle: result.post.owner_handle,
				viewer_veil_vote: result.post.viewer_veil_vote,
				viewer_veil_correct: result.post.viewer_veil_correct
			}
		});
	} catch (err) {
		if (err instanceof VeilError) return apiError(err.message, err.status);
		return apiError((err as Error).message, 400);
	}
};
