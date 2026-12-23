import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import {
	addTrackComment,
	addTrackToPlaylist,
	getTrack,
	listPlaylists,
	listTrackComments,
	toggleTrackLike,
	toggleTrackRepost
} from '$lib/server/music';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = await getDb();
	const track = await getTrack(db, params.id, locals.user?.id);
	if (!track) throw error(404, 'Track not found');
	return {
		track,
		comments: await listTrackComments(db, track.id),
		playlists: locals.user ? await listPlaylists(db, locals.user.handle) : [],
		isOwner: locals.user?.id === track.artist_id
	};
};

export const actions: Actions = {
	like: async ({ params, locals }) => {
		if (!locals.user) throw redirect(303, `/login?next=/tracks/${params.id}`);
		try {
			await toggleTrackLike(await getDb(), params.id, locals.user.id);
		} catch (err) {
			return fail(400, { error: (err as Error).message });
		}
		throw redirect(303, `/tracks/${params.id}`);
	},
	repost: async ({ params, locals }) => {
		if (!locals.user) throw redirect(303, `/login?next=/tracks/${params.id}`);
		try {
			await toggleTrackRepost(await getDb(), params.id, locals.user.id);
		} catch (err) {
			return fail(400, { error: (err as Error).message });
		}
		throw redirect(303, `/tracks/${params.id}`);
	},
	comment: async ({ request, params, locals }) => {
		if (!locals.user) throw redirect(303, `/login?next=/tracks/${params.id}`);
		const form = await request.formData();
		try {
			await addTrackComment(await getDb(), params.id, locals.user.id, {
				body: form.get('body'),
				timestampSeconds: form.get('timestampSeconds')
			});
		} catch (err) {
			return fail(400, { error: (err as Error).message });
		}
		throw redirect(303, `/tracks/${params.id}`);
	},
	addToPlaylist: async ({ request, params, locals }) => {
		if (!locals.user) throw redirect(303, `/login?next=/tracks/${params.id}`);
		const form = await request.formData();
		try {
			await addTrackToPlaylist(
				await getDb(),
				String(form.get('playlistId') ?? ''),
				locals.user.id,
				params.id
			);
		} catch (err) {
			return fail(400, { error: (err as Error).message });
		}
		throw redirect(303, `/tracks/${params.id}`);
	}
};
