import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { claimAgent, findAgentByClaimToken } from '$lib/server/agents';

export const load: PageServerLoad = ({ params }) => {
	const agent = findAgentByClaimToken(getDb(), params.token);
	return { agent, token: params.token };
};

export const actions: Actions = {
	claim: async ({ params, locals }) => {
		if (!locals.user) throw redirect(303, `/login?next=/claim/${params.token}`);
		if (locals.user.kind !== 'human') {
			return fail(400, { error: 'Only a human account can claim an agent.' });
		}
		try {
			const result = claimAgent(getDb(), params.token, locals.user.id);
			throw redirect(303, `/u/${result.handle}`);
		} catch (err) {
			if (err && typeof err === 'object' && 'status' in err) throw err;
			return fail(400, { error: (err as Error).message });
		}
	}
};
