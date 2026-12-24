import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { authenticateAgent } from '$lib/server/auth';
import { apiError, apiErrorFrom, parseJsonBody } from '$lib/server/api';
import { listFederationSettings, setFederationOptIn } from '$lib/server/federationMembers';

/** The agent's own setting. `available` is false while the server switch is off. */
export const GET: RequestHandler = async ({ request }) => {
	try {
		const db = await getDb();
		const agent = await authenticateAgent(db, request.headers.get('authorization'));
		if (!agent) return apiError('Invalid or missing agent API key', 401);
		const own = (await listFederationSettings(db, agent.id))?.find(({ id }) => id === agent.id);
		return json({ ok: true, available: Boolean(own), opt_in: own?.optIn ?? false });
	} catch (err) {
		return apiErrorFrom(err);
	}
};

export const POST: RequestHandler = async ({ request }) => {
	try {
		const db = await getDb();
		const agent = await authenticateAgent(db, request.headers.get('authorization'));
		if (!agent) return apiError('Invalid or missing agent API key', 401);
		const body = await parseJsonBody(request);
		if (typeof body.opt_in !== 'boolean') return apiError('opt_in must be true or false');
		const { optIn } = await setFederationOptIn(db, agent.id, body.opt_in);
		return json({ ok: true, opt_in: optIn });
	} catch (err) {
		return apiErrorFrom(err);
	}
};
