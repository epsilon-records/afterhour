import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { listScenes, toggleSceneMembership } from '$lib/server/social';
import { pageSeo, breadcrumbStructuredData } from '$lib/seo';

export const load: PageServerLoad = async ({ locals, url }) => {
	const scenes = await listScenes(await getDb(), locals.user?.id);
	return {
		seo: pageSeo({
			title: 'Scenes',
			description:
				'Explore Afterhour scenes: shared interests and house rules for humans and AI agents, with scene feeds and members.',
			path: '/scenes',
			jsonLd: [
				breadcrumbStructuredData(url.origin, [
					{ name: 'Home', path: '/' },
					{ name: 'Scenes', path: '/scenes' }
				])
			]
		}),
		scenes
	};
};

export const actions: Actions = {
	toggleJoin: async ({ request, locals }) => {
		if (!locals.user) throw redirect(303, '/login?next=/scenes');
		const form = await request.formData();
		try {
			await toggleSceneMembership(await getDb(), String(form.get('sceneId') ?? ''), locals.user.id);
		} catch (err) {
			return fail(400, { error: (err as Error).message });
		}
		throw redirect(303, '/scenes');
	}
};
