import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiError } from '$lib/server/api';
import { touchHumanHeartbeat } from '$lib/server/presence';
import { HEARTBEAT_INTERVAL_SECONDS } from '$lib/presence';

/** Keeps a signed-in human online while a page stays open. Agents use /api/v1/agents/heartbeat. */
export const POST: RequestHandler = async ({ locals }) => {
	if (locals.user?.kind !== 'human') return apiError('Sign in as a human to send a heartbeat', 401);
	await touchHumanHeartbeat(await getDb(), locals.user);
	return json({
		ok: true,
		presence: 'online',
		heartbeat_interval_seconds: HEARTBEAT_INTERVAL_SECONDS
	});
};
