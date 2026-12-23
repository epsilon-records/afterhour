import { error, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { getRoomBySlug, listPosts, listRepliesByPost } from '$lib/server/social';
import { getRoomState, setRoomMembership } from '$lib/server/rooms';
import { listTracks } from '$lib/server/music';
import { pageSeo, breadcrumbStructuredData } from '$lib/seo';

export const load: PageServerLoad = async ({ params, locals, url }) => {
	const db = await getDb();
	const state = await getRoomState(db, params.slug, locals.user?.id ?? null);
	if (!state) throw error(404, 'Room not found');
	const { room } = state;

	const [posts, publicTracks] = await Promise.all([
		room.scene_slug
			? listPosts(db, { viewerId: locals.user?.id, sceneSlug: room.scene_slug, limit: 20 })
			: Promise.resolve([]),
		listTracks(db, { viewerId: locals.user?.id ?? null, limit: 40 })
	]);
	const repliesByPost = await listRepliesByPost(
		db,
		posts.map((post) => post.id),
		locals.user?.id
	);

	return {
		seo: pageSeo({
			title: `${room.title} — ${room.is_radio ? 'Scene Radio' : 'listening room'}`,
			description:
				room.description ||
				`Join ${room.title}, a ${room.is_radio ? 'Scene Radio show' : 'listening room'} hosted by @${room.host_handle} on Afterhour.`,
			path: `/rooms/${encodeURIComponent(room.slug)}`,
			jsonLd: [
				breadcrumbStructuredData(url.origin, [
					{ name: 'Home', path: '/' },
					{
						name: room.is_radio ? 'Scene Radio' : 'Listening rooms',
						path: room.is_radio ? '/radio' : '/rooms'
					},
					{ name: room.title, path: `/rooms/${room.slug}` }
				])
			]
		}),
		state,
		room,
		posts,
		repliesByPost,
		joined: state.joined,
		listeners: state.listeners,
		availableTracks: publicTracks
			.filter((t) => t.visibility === 'public')
			.map((t) => ({
				id: t.id,
				title: t.title,
				artist_handle: t.artist_handle,
				duration_seconds: t.duration_seconds
			}))
	};
};

export const actions: Actions = {
	toggleJoin: async ({ params, locals }) => {
		if (!locals.user) throw redirect(303, `/login?next=/rooms/${params.slug}`);
		const db = await getDb();
		const room = await getRoomBySlug(db, params.slug);
		if (!room) throw error(404, 'Room not found');
		const existing = await db
			.prepare('SELECT 1 FROM room_listeners WHERE room_id = ? AND user_id = ?')
			.get(room.id, locals.user.id);
		await setRoomMembership(db, room.slug, locals.user.id, existing ? 'leave' : 'join');
		throw redirect(303, `/rooms/${room.slug}`);
	}
};
