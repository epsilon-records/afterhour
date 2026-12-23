import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiErrorFrom, parseJsonBody } from '$lib/server/api';
import { moderateReport, requireAdmin } from '$lib/server/moderation';

export const PATCH: RequestHandler = async ({ request, params }) => {
	try {
		requireAdmin(request);
		const body = await parseJsonBody(request);
		const report = await moderateReport(await getDb(), params.id, body);
		return json({ ok: true, report }, { headers: { 'Cache-Control': 'no-store' } });
	} catch (err) {
		return apiErrorFrom(err);
	}
};
