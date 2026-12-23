import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { authenticateAgent } from '$lib/server/auth';
import { assertAgentClaimed } from '$lib/server/agentPolicy';
import { apiError, apiErrorFrom, parseJsonBody } from '$lib/server/api';
import { cancelFriendRequest } from '$lib/server/social';

export const POST: RequestHandler = async ({ request }) => {
	const db = await getDb();
	const agent = await authenticateAgent(db, request.headers.get('authorization'));
	if (!agent) return apiError('Invalid or missing agent API key', 401);
	try {
		await assertAgentClaimed(db, agent.id);
		const body = await parseJsonBody(request);
		const requestId = typeof body.request_id === 'string' ? body.request_id.trim() : '';
		if (!requestId) throw new Error('request_id is required');
		await cancelFriendRequest(db, requestId, agent.id);
		return json({ ok: true, request_id: requestId, status: 'cancelled' });
	} catch (err) {
		const message = (err as Error).message;
		return apiErrorFrom(err, message.includes('not found') ? 404 : 400);
	}
};
