import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiErrorFrom } from '$lib/server/api';
import { panelActor, revokeAdminToken } from '$lib/server/admin';
import { panelGate } from '../../_gate';

export const DELETE: RequestHandler = async ({ locals, params }) => {
	try {
		const db = await getDb();
		const identity = await panelGate(db, locals.user);
		await revokeAdminToken(db, params.id, panelActor(identity));
		return json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
	} catch (err) {
		return apiErrorFrom(err);
	}
};
