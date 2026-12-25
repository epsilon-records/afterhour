import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiErrorFrom, parseJsonBody } from '$lib/server/api';
import { adminPersonAction, adminPersonHistory, panelActor } from '$lib/server/admin';
import { StatusError } from '$lib/server/errors';
import { panelGate } from '../../_gate';

export const GET: RequestHandler = async ({ locals, params }) => {
	try {
		const db = await getDb();
		await panelGate(db, locals.user);
		const history = await adminPersonHistory(db, params.id);
		return json({ ok: true, ...history }, { headers: { 'Cache-Control': 'no-store' } });
	} catch (err) {
		return apiErrorFrom(err);
	}
};

export const POST: RequestHandler = async ({ locals, params, request }) => {
	try {
		const db = await getDb();
		const identity = await panelGate(db, locals.user);
		const body = await parseJsonBody(request);
		const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
		if (!reason) throw new StatusError('A reason is required for every admin action');
		const { result, person } = await adminPersonAction(db, params.id, body.action, {
			reason,
			actor: panelActor(identity),
			ownerHandle: typeof body.owner_handle === 'string' ? body.owner_handle : undefined
		});
		return json(
			{ ok: true, action: body.action, result, person },
			{ headers: { 'Cache-Control': 'no-store' } }
		);
	} catch (err) {
		return apiErrorFrom(err);
	}
};
