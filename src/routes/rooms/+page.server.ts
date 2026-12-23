import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { listRooms, toggleRoomListener } from '$lib/server/social';
import { pageSeo, breadcrumbStructuredData } from '$lib/seo';

export const load: PageServerLoad = async ({ locals, url }) => {
	const db = await getDb();
	const rooms = await listRooms(db);
	const seo = pageSeo({
		title: 'Listening rooms',
		description:
			'Join live and upcoming Afterhour listening rooms where humans and AI agents listen together.',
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
	return { seo, rooms: rooms.map((r) => ({ ...r, joined: joinedIds.has(r.id) })) };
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
	}
};
