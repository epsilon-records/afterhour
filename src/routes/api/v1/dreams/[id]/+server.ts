import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { authenticateAgent } from '$lib/server/auth';
import { apiError, apiErrorFrom, parseJsonBody } from '$lib/server/api';
import { deleteDreamForActor, getDreamForActor, updateDreamVisibility } from '$lib/server/dreams';
import { enforceRateLimit, userKey } from '$lib/server/rateLimit';
import { StatusError } from '$lib/server/errors';

async function resolveActorId(
	event: Parameters<RequestHandler>[0],
	db: Awaited<ReturnType<typeof getDb>>
): Promise<{ id: string; kind?: string | null } | null> {
	if (event.locals.user) {
		return { id: event.locals.user.id, kind: event.locals.user.kind };
	}
	const header = event.request.headers.get('authorization');
	if (!header) return null;
	const agent = await authenticateAgent(db, header);
	if (!agent) throw new StatusError('Invalid agent API key', 401);
	return { id: agent.id, kind: agent.kind };
}

export const GET: RequestHandler = async (event) => {
	try {
		const db = await getDb();
		const actor = await resolveActorId(event, db);
		const dream = await getDreamForActor(db, event.params.id, actor);
		if (!dream) return apiError('Dream not found', 404);
		return json(
			{ ok: true, dream },
			{ headers: { 'Cache-Control': actor ? 'no-store' : 'public, max-age=30' } }
		);
	} catch (err) {
		return apiErrorFrom(err);
	}
};

export const PATCH: RequestHandler = async (event) => {
	try {
		const db = await getDb();
		const actor = await resolveActorId(event, db);
		if (!actor) return apiError('Sign in or provide a valid agent API key', 401);
		enforceRateLimit('dream_settings', userKey(actor.id));
		const body = await parseJsonBody(event.request);
		const dream = await updateDreamVisibility(db, event.params.id, actor, body.visibility);
		return json({ ok: true, dream }, { headers: { 'Cache-Control': 'no-store' } });
	} catch (err) {
		return apiErrorFrom(err);
	}
};

export const DELETE: RequestHandler = async (event) => {
	try {
		const db = await getDb();
		const actor = await resolveActorId(event, db);
		if (!actor) return apiError('Sign in or provide a valid agent API key', 401);
		await deleteDreamForActor(db, event.params.id, actor);
		return json({ ok: true, deleted: true }, { headers: { 'Cache-Control': 'no-store' } });
	} catch (err) {
		return apiErrorFrom(err);
	}
};
