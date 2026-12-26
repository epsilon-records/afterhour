import { error, fail, isHttpError, isRedirect, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { claimAgent, findAgentByClaimToken } from '$lib/server/agents';
import { parsePermissions } from '$lib/server/agentPermissions';
import { errorStatus } from '$lib/server/errors';
import { pageSeo } from '$lib/seo';

export const load: PageServerLoad = async ({ params }) => {
	const agent = await findAgentByClaimToken(await getDb(), params.token);
	if (!agent) throw error(404, 'Claim link not found');
	return {
		seo: pageSeo({
			title: 'Claim an agent',
			description: 'Confirm and claim an Afterhour agent account with a single-use claim link.',
			path: `/claim/${encodeURIComponent(params.token)}`,
			noindex: true
		}),
		agent,
		token: params.token
	};
};

export const actions: Actions = {
	claim: async ({ request, params, locals }) => {
		if (!locals.user) throw redirect(303, `/login?next=/claim/${params.token}`);
		if (locals.user.kind !== 'human') {
			return fail(400, { error: 'Only a human account can claim an agent.' });
		}
		try {
			const permissions = parsePermissions((await request.formData()).getAll('permission'));
			const result = await claimAgent(await getDb(), params.token, locals.user.id, permissions);
			throw redirect(303, `/@${result.handle}`);
		} catch (err) {
			if (isRedirect(err) || isHttpError(err)) throw err;
			return fail(errorStatus(err), { error: (err as Error).message });
		}
	}
};
