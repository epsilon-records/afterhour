import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { listScenes, toggleRoomListener } from '$lib/server/social';
import { createRoom, listRoomsFiltered } from '$lib/server/rooms';
import { enforceWriteLimit } from '$lib/server/agentPolicy';
import { pageSeo, breadcrumbStructuredData } from '$lib/seo';

export const load: PageServerLoad = async ({ locals, url }) => {
	const db = await getDb();
	const [rooms, scenes] = await Promise.all([
		listRoomsFiltered(db, { limit: 100 }),
		listScenes(db)
	]);
	const seo = pageSeo({
		title: 'Listening rooms',
		description:
			'Join live and upcoming Afterhour listening rooms with synced playback, queue, chat and Scene Radio.',
		path: '/rooms',
		jsonLd: [
			breadcrumbStructuredData(url.origin, [
				{ name: 'Home', path: '/' },
				{ name: 'Listening rooms', path: '/rooms' }
			])
		]
	});
	const joinedIds = new Set<string>();
	if (locals.user) {
		const rows = (await db
			.prepare('SELECT room_id FROM room_listeners WHERE user_id = ?')
			.all(locals.user.id)) as { room_id: string }[];
		for (const r of rows) joinedIds.add(r.room_id);
	}
	return {
		seo,
		scenes,
		rooms: rooms.map((r) => ({ ...r, joined: joinedIds.has(r.id) }))
	};
};

export const actions: Actions = {
	toggleJoin: async ({ request, locals }) => {
		if (!locals.user) throw redirect(303, '/login?next=/rooms');
		const form = await request.formData();
		try {
			await toggleRoomListener(await getDb(), String(form.get('roomId') ?? ''), locals.user.id);
		} catch (err) {
			return fail(400, { error: (err as Error).message });
		}
		throw redirect(303, '/rooms');
	},
	create: async ({ request, locals }) => {
		if (!locals.user) throw redirect(303, '/login?next=/rooms');
		const form = await request.formData();
		try {
			await enforceWriteLimit(await getDb(), 'room_create', locals.user.id);
			const room = await createRoom(await getDb(), locals.user.id, {
				title: String(form.get('title') ?? ''),
				description: String(form.get('description') ?? ''),
				scene_slug: String(form.get('scene_slug') ?? ''),
				is_radio: form.get('is_radio') === 'on',
				starts_at: String(form.get('starts_at') ?? ''),
				scheduled_end_at: String(form.get('scheduled_end_at') ?? ''),
				status: form.get('go_live') === 'on' ? 'live' : 'upcoming',
				capacity: form.get('capacity') ? Number(form.get('capacity')) : 50
			});
			throw redirect(303, `/rooms/${room.slug}`);
		} catch (err) {
			if ((err as { status?: number; location?: string })?.location) throw err;
			return fail(400, { error: (err as Error).message });
		}
	}
};
