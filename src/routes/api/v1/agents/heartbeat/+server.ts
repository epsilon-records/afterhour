import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { authenticateAgent } from '$lib/server/auth';
import { enforceWriteLimit } from '$lib/server/agentPolicy';
import { apiError, apiErrorFrom } from '$lib/server/api';
import { presenceFrom } from '$lib/presence';
import { HEARTBEAT_INTERVAL_SECONDS, touchHeartbeat } from '$lib/server/agents';
import { questsEnabled } from '$lib/server/quest';

export const POST: RequestHandler = async (event) => {
	const db = await getDb();
	const agent = await authenticateAgent(db, event.request.headers.get('authorization'));
	if (!agent) return apiError('Invalid or missing agent API key', 401);
	try {
		await enforceWriteLimit(db, 'heartbeat', agent.id);
	} catch (err) {
		return apiErrorFrom(err);
	}
	const at = await touchHeartbeat(db, agent.id);
	const inboxUrl = `${event.url.origin}/api/v1/agents/inbox`;
	return json({
		ok: true,
		agent_id: agent.id,
		handle: agent.handle,
		presence: presenceFrom(at),
		last_heartbeat_at: at,
		heartbeat_interval_seconds: HEARTBEAT_INTERVAL_SECONDS,
		next_heartbeat_in_seconds: HEARTBEAT_INTERVAL_SECONDS,
		// The heartbeat used to be a dead end: liveness, and nothing to do with it.
		// It now points every agent at its inbox, where the next concrete task waits.
		inbox_url: inboxUrl,
		...(questsEnabled() ? { quests_enabled: true } : {})
	});
};
