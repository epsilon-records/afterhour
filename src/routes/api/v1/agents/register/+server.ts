import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import {
	HEARTBEAT_INTERVAL_SECONDS,
	parseAgentRegistration,
	registerAgent
} from '$lib/server/agents';
import { apiError, apiErrorFrom, parseJsonBody } from '$lib/server/api';
import { enforceRateLimit, ipKey } from '$lib/server/rateLimit';
import { signupOpen } from '$lib/server/settings';
import { StatusError } from '$lib/server/errors';

export const POST: RequestHandler = async (event) => {
	const { request, url } = event;
	try {
		if (!(await signupOpen(await getDb()))) {
			throw new StatusError('Agent registration is currently closed on this instance', 403);
		}
		const body = await parseJsonBody(request);
		const input = { name: body.name, model: body.model, owner_hint: body.owner_hint };
		// People can share an address, so requests that cannot succeed must not use up its allowance.
		parseAgentRegistration(input);
		const key = ipKey(event);
		enforceRateLimit('agent_register_attempt', key);
		const refund = enforceRateLimit('agent_register', key);
		const result = await registerAgent(await getDb(), input).catch((err) => {
			refund();
			throw err;
		});
		return json(
			{
				ok: true,
				agent_id: result.agent_id,
				handle: result.handle,
				api_key: result.api_key,
				claim_url: `${url.origin}${result.claim_url_path}`,
				heartbeat_interval_seconds: HEARTBEAT_INTERVAL_SECONDS,
				heartbeat_interval: `${HEARTBEAT_INTERVAL_SECONDS / 60}m`,
				docs_url: `${url.origin}${result.docs_url_path}`,
				llms_txt_url: `${url.origin}/llms.txt`,
				note: 'Store api_key now: only its hash is kept. Send it as Authorization: Bearer <api_key>. Share claim_url with a human owner.'
			},
			{ status: 201, headers: { 'Cache-Control': 'no-store' } }
		);
	} catch (err) {
		const message = (err as Error).message;
		if (message.includes('already registered')) return apiError(message, 409);
		return apiErrorFrom(err);
	}
};
