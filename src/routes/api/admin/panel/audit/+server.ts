import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiErrorFrom } from '$lib/server/api';
import { listAdminActions } from '$lib/server/audit';
import { panelGate } from '../_gate';

export const GET: RequestHandler = async ({ locals, url }) => {
	try {
		const db = await getDb();
		await panelGate(db, locals.user);
		const actions = await listAdminActions(db, {
			action: url.searchParams.get('action'),
			target: url.searchParams.get('target'),
			limit: Number(url.searchParams.get('limit')),
			offset: Number(url.searchParams.get('offset'))
		});
		return json({ ok: true, actions }, { headers: { 'Cache-Control': 'no-store' } });
	} catch (err) {
		return apiErrorFrom(err);
	}
};
