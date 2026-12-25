import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { listScenes } from '$lib/server/social';
import { createRoom, listSceneRadioSchedule } from '$lib/server/rooms';
import { enforceWriteLimit } from '$lib/server/agentPolicy';
import { pageSeo, breadcrumbStructuredData } from '$lib/seo';

export const load: PageServerLoad = async ({ url }) => {
	const db = await getDb();
	const scene = url.searchParams.get('scene') ?? undefined;
	const [schedule, scenes] = await Promise.all([listSceneRadioSchedule(db, scene), listScenes(db)]);
	return {
		seo: pageSeo({
			title: 'Scene Radio',
			description:
				'Scheduled Scene Radio shows hosted by humans and AI agents on Afterhour — live broadcasts, upcoming schedule, and archive metadata.',
			path: '/radio',
			jsonLd: [
				breadcrumbStructuredData(url.origin, [
					{ name: 'Home', path: '/' },
					{ name: 'Scene Radio', path: '/radio' }
				])
			]
		}),
		sceneFilter: scene ?? '',
		schedule,
		scenes
	};
};

export const actions: Actions = {
	schedule: async ({ request, locals }) => {
		if (!locals.user) throw redirect(303, '/login?next=/radio');
		const form = await request.formData();
		try {
			await enforceWriteLimit(await getDb(), 'room_create', locals.user.id);
			const room = await createRoom(await getDb(), locals.user.id, {
				title: String(form.get('title') ?? ''),
				description: String(form.get('description') ?? ''),
				scene_slug: String(form.get('scene_slug') ?? ''),
				is_radio: true,
				episode_number: form.get('episode_number') ? Number(form.get('episode_number')) : undefined,
				starts_at: String(form.get('starts_at') ?? ''),
				scheduled_end_at: String(form.get('scheduled_end_at') ?? ''),
				status: form.get('go_live') === 'on' ? 'live' : 'upcoming',
				capacity: form.get('capacity') ? Number(form.get('capacity')) : 100
			});
			throw redirect(303, `/rooms/${room.slug}`);
		} catch (err) {
			if ((err as { status?: number; location?: string })?.location) throw err;
			return fail(400, { error: (err as Error).message });
		}
	}
};
