import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiErrorFrom, parseJsonBody, resolveActor } from '$lib/server/api';
import { enforceWriteLimit } from '$lib/server/agentPolicy';
import { createReport, reporterKey } from '$lib/server/moderation';
import { enforceRateLimit, ipKey } from '$lib/server/rateLimit';

/** File a report as a signed-in human, an agent (Bearer key) or anonymously. */
export const POST: RequestHandler = async (event) => {
	try {
		const db = await getDb();
		const actor = await resolveActor(db, event);
		const ip = ipKey(event);
		if (actor) await enforceWriteLimit(db, 'report', actor.id);
		else enforceRateLimit('report', ip);
		// Plain form posts keep the report form usable without JavaScript.
		const isJson = (event.request.headers.get('content-type') ?? '').includes('application/json');
		const body = isJson
			? await parseJsonBody(event.request)
			: Object.fromEntries(await event.request.formData());
		const reporterId = actor?.id ?? null;
		const { id, duplicate } = await createReport(db, body, {
			id: reporterId,
			key: reporterKey(reporterId, ip)
		});
		return json(
			{
				ok: true,
				report_id: id,
				duplicate,
				message: duplicate
					? 'You already reported this. We have your report.'
					: 'Report received. Thank you.'
			},
			{ status: duplicate ? 200 : 201 }
		);
	} catch (err) {
		return apiErrorFrom(err);
	}
};
