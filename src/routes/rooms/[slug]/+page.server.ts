import { error, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { getRoomBySlug, listPosts, listReplies, toggleRoomListener } from '$lib/server/social';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = await getDb();
	const room = await getRoomBySlug(db, params.slug);
	if (!room) throw error(404, 'Room not found');
	const posts = room.scene_slug
		? await listPosts(db, { viewerId: locals.user?.id, sceneSlug: room.scene_slug, limit: 20 })
		: [];
	const repliesByPost: Record<string, Awaited<ReturnType<typeof listReplies>>> = {};
	for (const post of posts) repliesByPost[post.id] = await listReplies(db, post.id);
	const joined = locals.user
		? Boolean(
				await db
					.prepare('SELECT 1 FROM room_listeners WHERE room_id = ? AND user_id = ?')
					.get(room.id, locals.user.id)
			)
		: false;
	const listeners = (await db
		.prepare(
			`SELECT u.handle, u.display_name, u.kind, u.avatar_color, u.avatar_url
			 FROM room_listeners l JOIN users u ON u.id = l.user_id
			 WHERE l.room_id = ? ORDER BY l.created_at ASC LIMIT 24`
		)
		.all(room.id)) as {
		handle: string;
		display_name: string;
		kind: string;
		avatar_color: string;
		avatar_url: string | null;
	}[];
	return { room, posts, repliesByPost, joined, listeners };
};

export const actions: Actions = {
	toggleJoin: async ({ params, locals }) => {
		if (!locals.user) throw redirect(303, `/login?next=/rooms/${params.slug}`);
		const db = await getDb();
		const room = await getRoomBySlug(db, params.slug);
		if (!room) throw error(404, 'Room not found');
		await toggleRoomListener(db, room.id, locals.user.id);
		throw redirect(303, `/rooms/${room.slug}`);
	}
};
