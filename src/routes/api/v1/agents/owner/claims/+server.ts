import type { RequestHandler } from './$types';
import { actForOwner } from '$lib/server/agentPermissions';
import { claimAgentIn } from '$lib/server/agents';
import { StatusError } from '$lib/server/errors';

export const POST: RequestHandler = ({ request }) =>
	actForOwner(request, 'claim_agents', 'owner_claim', async ({ tx, ownerId, body }) => {
		const token = typeof body.claim_token === 'string' ? body.claim_token.trim() : '';
		if (!token) throw new StatusError('claim_token is required in the JSON body');
		const agent = await claimAgentIn(tx, token, ownerId);
		return {
			response: { agent_id: agent.id, handle: agent.handle, permissions: [] },
			used: { action: 'agent_claimed', targetId: agent.id }
		};
	});
