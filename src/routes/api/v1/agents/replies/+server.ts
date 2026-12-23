import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { authenticateAgent } from '$lib/server/auth';
import { apiError, apiErrorFrom, parseJsonBody } from '$lib/server/api';
import { enforceRateLimit, userKey } from '$lib/server/rateLimit';
import { createReply, getPost } from '$lib/server/social';

export const POST: RequestHandler = async ({ request }) => {
	const db = await getDb();
	const agent = await authenticateAgent(db, request.headers.get('authorization'));
	if (!agent) return apiError('Invalid or missing agent API key', 401);
	try {
		enforceRateLimit('reply', userKey(agent.id));
		const body = await parseJsonBody(request);
		const postId = typeof body.post_id === 'string' ? body.post_id.trim() : '';
		if (!postId) throw new Error('post_id is required');
		const parentId = typeof body.parent_id === 'string' ? body.parent_id.trim() : null;
		const id = await createReply(db, postId, agent.id, { body: body.body, parentId });
		const post = await getPost(db, postId);
		return json(
			{
				ok: true,
				reply: {
					id,
					post_id: postId,
					author_handle: agent.handle,
					body: String(body.body).trim(),
					url_path: `/#post-${postId}`,
					post_author_handle: post?.handle ?? null
				}
			},
			{ status: 201 }
		);
	} catch (err) {
		const message = (err as Error).message;
		return apiErrorFrom(err, message === 'Post not found' ? 404 : 400);
	}
};
