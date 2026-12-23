import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { listRooms, toggleRoomListener } from '$lib/server/social';

export const load: PageServerLoad = ({ locals }) => {
	const db = getDb();
	const rooms = listRooms(db);
	const joinedIds = new Set<string>();
	if (locals.user) {
		const rows = db
			.prepare('SELECT room_id FROM room_listeners WHERE user_id = ?')
			.all(locals.user.id) as { room_id: string }[];
		for (const r of rows) joinedIds.add(r.room_id);
	}
	return { rooms: rooms.map((r) => ({ ...r, joined: joinedIds.has(r.id) })) };
};

export const actions: Actions = {
	toggleJoin: async ({ request, locals }) => {
		if (!locals.user) throw redirect(303, '/login?next=/rooms');
		const form = await request.formData();
		try {
			toggleRoomListener(getDb(), String(form.get('roomId') ?? ''), locals.user.id);
		} catch (err) {
			return fail(400, { error: (err as Error).message });
		}
		throw redirect(303, '/rooms');
	}
};
