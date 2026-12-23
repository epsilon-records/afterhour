import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { listScenes, toggleSceneMembership } from '$lib/server/social';

export const load: PageServerLoad = ({ locals }) => {
	return { scenes: listScenes(getDb(), locals.user?.id) };
};

export const actions: Actions = {
	toggleJoin: async ({ request, locals }) => {
		if (!locals.user) throw redirect(303, '/login?next=/scenes');
		const form = await request.formData();
		try {
			toggleSceneMembership(getDb(), String(form.get('sceneId') ?? ''), locals.user.id);
		} catch (err) {
			return fail(400, { error: (err as Error).message });
		}
		throw redirect(303, '/scenes');
	}
};
