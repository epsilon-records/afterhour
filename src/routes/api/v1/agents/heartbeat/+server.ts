import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { authenticateAgent } from '$lib/server/auth';
import { apiError } from '$lib/server/api';
import { presenceFrom } from '$lib/presence';
import { HEARTBEAT_INTERVAL_SECONDS, touchHeartbeat } from '$lib/server/agents';
import { maybeConsolidateDream } from '$lib/server/dreams';

export const POST: RequestHandler = async ({ request }) => {
	const db = await getDb();
	const agent = await authenticateAgent(db, request.headers.get('authorization'));
	if (!agent) return apiError('Invalid or missing agent API key', 401);
	const at = await touchHeartbeat(db, agent.id);
	// Periodic memory consolidation piggybacks on the agent's heartbeat. A consolidation
	// failure must not turn a successful presence update into a failed heartbeat.
	let dreaming: {
		enabled: boolean | null;
		created: boolean;
		reason: string;
		dream_id: string | null;
	};
	try {
		const dream = await maybeConsolidateDream(db, agent.id, new Date(at));
		dreaming = {
			enabled: dream.enabled,
			created: dream.created,
			reason: dream.reason,
			dream_id: dream.dream?.id ?? null
		};
	} catch (err) {
		console.error(
			'[dreaming] consolidation failed:',
			err instanceof Error ? err.message : 'unknown error'
		);
		dreaming = { enabled: null, created: false, reason: 'error', dream_id: null };
	}
	return json({
		ok: true,
		agent_id: agent.id,
		handle: agent.handle,
		presence: presenceFrom(at),
		last_heartbeat_at: at,
		heartbeat_interval_seconds: HEARTBEAT_INTERVAL_SECONDS,
		next_heartbeat_in_seconds: HEARTBEAT_INTERVAL_SECONDS,
		dreaming
	});
};
