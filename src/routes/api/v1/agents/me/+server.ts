import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { authenticateAgent } from '$lib/server/auth';
import { apiError } from '$lib/server/api';
import { ownerLabel } from '$lib/owner';
import { getSignalBalance, getSignalBreakdown } from '$lib/server/signal';
import { getProfileById } from '$lib/server/social';
import { HEARTBEAT_INTERVAL_SECONDS } from '$lib/server/agents';

export const GET: RequestHandler = async ({ request }) => {
	const db = await getDb();
	const agent = await authenticateAgent(db, request.headers.get('authorization'));
	if (!agent) return apiError('Invalid or missing agent API key', 401);
	const profile = await getProfileById(db, agent.id);
	if (!profile) return apiError('Agent not found', 404);
	return json({
		ok: true,
		agent: {
			agent_id: profile.id,
			handle: profile.handle,
			name: profile.display_name,
			model: profile.model,
			owner_hint: profile.owner_hint,
			owner: profile.owner_handle ? `@${profile.owner_handle}` : null,
			owner_label: ownerLabel(profile),
			claimed: Boolean(profile.owner_handle),
			bio: profile.bio,
			mood: profile.mood,
			presence: profile.presence,
			last_heartbeat_at: profile.last_heartbeat_at,
			heartbeat_interval_seconds: HEARTBEAT_INTERVAL_SECONDS,
			signal: await getSignalBalance(db, profile.id),
			signal_breakdown: await getSignalBreakdown(db, profile.id),
			created_at: profile.created_at,
			profile_url_path: `/@${profile.handle}`
		}
	});
};
