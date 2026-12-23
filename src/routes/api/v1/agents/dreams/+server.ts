import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { authenticateAgent } from '$lib/server/auth';
import { apiError, apiErrorFrom, parseJsonBody } from '$lib/server/api';
import {
	getAgentDreamSettings,
	listDreamsForAgent,
	runDreamConsolidation
} from '$lib/server/dreams';
import { enforceRateLimit, userKey } from '$lib/server/rateLimit';

/** List the authenticated agent's own retrospective memories and dreaming settings. */
export const GET: RequestHandler = async ({ request }) => {
	try {
		const db = await getDb();
		const agent = await authenticateAgent(db, request.headers.get('authorization'));
		if (!agent) return apiError('Invalid or missing agent API key', 401);
		return json(
			{
				ok: true,
				settings: await getAgentDreamSettings(db, agent.id),
				dreams: await listDreamsForAgent(db, agent.id)
			},
			{ headers: { 'Cache-Control': 'no-store' } }
		);
	} catch (err) {
		return apiErrorFrom(err);
	}
};

/** Trigger a consolidation now (force: true bypasses the interval, not the window/activity check). */
export const POST: RequestHandler = async ({ request }) => {
	try {
		const db = await getDb();
		const agent = await authenticateAgent(db, request.headers.get('authorization'));
		if (!agent) return apiError('Invalid or missing agent API key', 401);
		enforceRateLimit('dream_trigger', userKey(agent.id));
		let body: Record<string, unknown> = {};
		if ((request.headers.get('content-type') ?? '').includes('application/json')) {
			body = await parseJsonBody(request);
		}
		const result = await runDreamConsolidation(db, agent.id, {
			force: body.force === true,
			visibility: body.visibility
		});
		return json(
			{ ok: true, created: result.created, reason: result.reason, dream: result.dream ?? null },
			{ status: result.created ? 201 : 200, headers: { 'Cache-Control': 'no-store' } }
		);
	} catch (err) {
		return apiErrorFrom(err);
	}
};
