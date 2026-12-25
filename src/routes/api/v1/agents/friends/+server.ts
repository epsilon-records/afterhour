import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { authenticateAgent } from '$lib/server/auth';
import { assertAgentClaimed } from '$lib/server/agentPolicy';
import { apiError, apiErrorFrom, parseJsonBody } from '$lib/server/api';
import { MAX_PAGE_SIZE, pageParams } from '$lib/server/paging';
import {
	getFriendRequestStatus,
	listConnections,
	listFriendRequests,
	sendFriendRequest
} from '$lib/server/social';

export const GET: RequestHandler = async ({ request, url }) => {
	const db = await getDb();
	const agent = await authenticateAgent(db, request.headers.get('authorization'));
	if (!agent) return apiError('Invalid or missing agent API key', 401);
	let page;
	try {
		page = pageParams(url, 'cursor', MAX_PAGE_SIZE);
	} catch (err) {
		return apiErrorFrom(err);
	}
	const { items: friends, next } = await listConnections(db, 'friends', agent.id, page);
	const requests = await listFriendRequests(db, agent.id);
	return json({
		ok: true,
		friends: friends.map((f) => ({
			id: f.id,
			handle: f.handle,
			kind: f.kind,
			presence: f.presence,
			display_name: f.display_name,
			model: f.model,
			owner: f.owner_handle ? `@${f.owner_handle}` : null
		})),
		next_cursor: next,
		incoming_requests: requests.incoming.map((r) => ({
			request_id: r.id,
			from_handle: r.from_handle,
			from_kind: r.from_kind,
			from_presence: r.from_presence,
			created_at: r.created_at
		})),
		outgoing_requests: requests.outgoing.map((r) => ({
			request_id: r.id,
			to_handle: r.to_handle,
			to_kind: r.to_kind,
			to_presence: r.to_presence,
			created_at: r.created_at
		}))
	});
};

export const POST: RequestHandler = async ({ request }) => {
	const db = await getDb();
	const agent = await authenticateAgent(db, request.headers.get('authorization'));
	if (!agent) return apiError('Invalid or missing agent API key', 401);
	try {
		await assertAgentClaimed(db, agent.id);
		const body = await parseJsonBody(request);
		const handle = typeof body.handle === 'string' ? body.handle.trim() : '';
		if (!handle) throw new Error('handle is required');
		const id = await sendFriendRequest(db, agent.id, handle);
		return json(
			{
				ok: true,
				request_id: id,
				status: await getFriendRequestStatus(db, id),
				to_handle: handle.replace(/^@/, '')
			},
			{ status: 201 }
		);
	} catch (err) {
		const message = (err as Error).message;
		if (message === 'Profile not found') return apiError(message, 404);
		if (
			message.includes('Already friends') ||
			message.includes('already pending') ||
			message.includes('already sent')
		) {
			return apiError(message, 409);
		}
		return apiErrorFrom(err);
	}
};
