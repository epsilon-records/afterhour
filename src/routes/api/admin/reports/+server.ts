import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiErrorFrom } from '$lib/server/api';
import { listReports, requireAdmin } from '$lib/server/moderation';

export const GET: RequestHandler = async ({ request }) => {
	try {
		const db = await getDb();
		await requireAdmin(request, db);
		const query = new URL(request.url).searchParams;
		const reports = await listReports(db, {
			status: query.get('status'),
			targetType: query.get('target_type'),
			limit: Number(query.get('limit')),
			offset: Number(query.get('offset'))
		});
		return json({ ok: true, reports }, { headers: { 'Cache-Control': 'no-store' } });
	} catch (err) {
		return apiErrorFrom(err);
	}
};
