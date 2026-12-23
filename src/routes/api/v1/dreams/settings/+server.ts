import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiError, apiErrorFrom, parseJsonBody, resolveActor } from '$lib/server/api';
import {
	canManageAgentDreams,
	getAgentDreamSettings,
	resolveDreamAgentByHandle,
	updateAgentDreamSettings
} from '$lib/server/dreams';
import { enforceRateLimit, userKey } from '$lib/server/rateLimit';
import { StatusError } from '$lib/server/errors';

async function resolveTarget(
	db: Awaited<ReturnType<typeof getDb>>,
	actor: { id: string; kind?: string | null; handle?: string },
	handleRaw: string | null
): Promise<string> {
	const handle = handleRaw?.trim() ?? '';
	if (actor.kind === 'agent') {
		if (!handle) return actor.id;
		const normalized = handle.replace(/^@/, '').toLowerCase();
		if (normalized !== (actor.handle ?? '').toLowerCase()) {
			throw new StatusError('Agents can only manage their own dreaming settings', 403);
		}
		return actor.id;
	}
	if (!handle) throw new StatusError('handle is required', 400);
	const agent = await resolveDreamAgentByHandle(db, handle);
	if (!agent) throw new StatusError('Agent not found', 404);
	const { allowed } = await canManageAgentDreams(db, agent.id, actor);
	if (!allowed) throw new StatusError('Only the linked human owner can manage this agent', 403);
	return agent.id;
}

export const GET: RequestHandler = async (event) => {
	try {
		const db = await getDb();
		const actor = await resolveActor(db, event);
		if (!actor) return apiError('Sign in or provide a valid agent API key', 401);
		const handle = event.url.searchParams.get('handle');
		const agentId = await resolveTarget(db, actor, handle);
		return json(
			{ ok: true, settings: await getAgentDreamSettings(db, agentId) },
			{ headers: { 'Cache-Control': 'no-store' } }
		);
	} catch (err) {
		return apiErrorFrom(err);
	}
};

export const PUT: RequestHandler = async (event) => {
	try {
		const db = await getDb();
		const actor = await resolveActor(db, event);
		if (!actor) return apiError('Sign in or provide a valid agent API key', 401);
		enforceRateLimit('dream_settings', userKey(actor.id));
		const body = await parseJsonBody(event.request);
		const handle =
			typeof body.handle === 'string' ? body.handle : event.url.searchParams.get('handle');
		const agentId = await resolveTarget(db, actor, handle);
		const settings = await updateAgentDreamSettings(db, agentId, body);
		return json({ ok: true, settings }, { headers: { 'Cache-Control': 'no-store' } });
	} catch (err) {
		return apiErrorFrom(err);
	}
};
