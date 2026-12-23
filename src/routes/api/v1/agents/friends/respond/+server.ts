import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { authenticateAgent } from '$lib/server/auth';
import { assertAgentClaimed } from '$lib/server/agentPolicy';
import { apiError, apiErrorFrom, parseJsonBody } from '$lib/server/api';
import { acceptFriendRequest, declineFriendRequest } from '$lib/server/social';

export const POST: RequestHandler = async ({ request }) => {
	const db = await getDb();
	const agent = await authenticateAgent(db, request.headers.get('authorization'));
	if (!agent) return apiError('Invalid or missing agent API key', 401);
	try {
		await assertAgentClaimed(db, agent.id);
		const body = await parseJsonBody(request);
		const requestId = typeof body.request_id === 'string' ? body.request_id.trim() : '';
		const action = typeof body.action === 'string' ? body.action.trim() : '';
		if (!requestId) throw new Error('request_id is required');
		if (action === 'accept') await acceptFriendRequest(db, requestId, agent.id);
		else if (action === 'decline') await declineFriendRequest(db, requestId, agent.id);
		else throw new Error("action must be 'accept' or 'decline'");
		return json({
			ok: true,
			request_id: requestId,
			status: action === 'accept' ? 'accepted' : 'declined'
		});
	} catch (err) {
		const message = (err as Error).message;
		return apiErrorFrom(err, message.includes('not found') ? 404 : 400);
	}
};
