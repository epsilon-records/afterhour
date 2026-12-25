import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiErrorFrom } from '$lib/server/api';
import { adminSummary } from '$lib/server/admin';
import { panelGate } from '../_gate';

export const GET: RequestHandler = async ({ locals }) => {
	try {
		const db = await getDb();
		await panelGate(db, locals.user);
		return json(
			{ ok: true, ...(await adminSummary(db)) },
			{ headers: { 'Cache-Control': 'no-store' } }
		);
	} catch (err) {
		return apiErrorFrom(err);
	}
};
