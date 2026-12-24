import type { RequestHandler } from './$types';
import { actForOwner } from '$lib/server/agentPermissions';
import { listFriendRequests } from '$lib/server/social';

export const GET: RequestHandler = ({ request }) =>
	actForOwner(request, 'friend_requests', 'owner_read', async ({ tx, ownerId }) => {
		const { incoming } = await listFriendRequests(tx, ownerId);
		return {
			response: {
				incoming_requests: incoming.map((r) => ({
					request_id: r.id,
					from_handle: r.from_handle,
					from_kind: r.from_kind,
					from_presence: r.from_presence,
					created_at: r.created_at
				}))
			}
		};
	});
