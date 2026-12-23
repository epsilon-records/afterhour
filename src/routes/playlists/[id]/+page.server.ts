import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { addTrackToPlaylist, getPlaylist, listTracks } from '$lib/server/music';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = await getDb();
	const playlist = await getPlaylist(db, params.id, locals.user?.id);
	if (!playlist) throw error(404, 'Playlist not found');
	return {
		playlist,
		isOwner: locals.user?.id === playlist.owner_id,
		allTracks:
			locals.user?.id === playlist.owner_id
				? await listTracks(db, { viewerId: locals.user.id })
				: []
	};
};

export const actions: Actions = {
	addTrack: async ({ request, params, locals }) => {
		if (!locals.user) throw redirect(303, `/login?next=/playlists/${params.id}`);
		const form = await request.formData();
		try {
			await addTrackToPlaylist(
				await getDb(),
				params.id,
				locals.user.id,
				String(form.get('trackId') ?? '')
			);
		} catch (err) {
			return fail(400, { error: (err as Error).message });
		}
		throw redirect(303, `/playlists/${params.id}`);
	}
};
