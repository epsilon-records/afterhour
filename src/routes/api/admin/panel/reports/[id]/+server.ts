import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiErrorFrom, parseJsonBody } from '$lib/server/api';
import { moderateReport } from '$lib/server/moderation';
import { panelActor } from '$lib/server/admin';
import { StatusError } from '$lib/server/errors';
import { panelGate } from '../../_gate';

export const POST: RequestHandler = async ({ locals, params, request }) => {
	try {
		const db = await getDb();
		const identity = await panelGate(db, locals.user);
		const body = await parseJsonBody(request);
		const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
		if (!reason) throw new StatusError('A reason is required for every admin action');
		const report = await moderateReport(db, params.id, {
			status: body.status,
			action: body.action,
			reason,
			actor: panelActor(identity)
		});
		return json({ ok: true, report }, { headers: { 'Cache-Control': 'no-store' } });
	} catch (err) {
		return apiErrorFrom(err);
	}
};
