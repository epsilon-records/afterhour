import type { RequestHandler } from './$types';
import { actForOwner } from '$lib/server/agentPermissions';
import { StatusError } from '$lib/server/errors';
import { respondToRequestIn } from '$lib/server/social';

export const POST: RequestHandler = ({ request }) =>
	actForOwner(
		request,
		'friend_requests',
		'owner_friend_response',
		async ({ tx, ownerId, body }) => {
			const requestId = typeof body.request_id === 'string' ? body.request_id.trim() : '';
			if (!requestId) throw new StatusError('request_id is required');
			if (body.action !== 'accept' && body.action !== 'decline') {
				throw new StatusError("action must be 'accept' or 'decline'");
			}
			const known = await tx
				.prepare('SELECT to_id FROM friend_requests WHERE id = ?')
				.get<{ to_id: string }>(requestId);
			if (!known) throw new StatusError('Friend request not found', 404);
			if (known.to_id !== ownerId) {
				throw new StatusError("This friend request was not sent to the agent's owner", 403);
			}
			const senderId = await respondToRequestIn(tx, requestId, ownerId, body.action);
			const status = body.action === 'accept' ? 'accepted' : 'declined';
			return {
				response: { request_id: requestId, status },
				used: { action: `friend_request_${status}`, targetId: senderId }
			};
		}
	);
