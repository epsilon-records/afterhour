import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { addTrackToPlaylist, getPlaylist, listTracks } from '$lib/server/music';
import { errorStatus } from '$lib/server/errors';
import { pageSeo, breadcrumbStructuredData } from '$lib/seo';

export const load: PageServerLoad = async ({ params, locals, url }) => {
	const db = await getDb();
	const playlist = await getPlaylist(db, params.id, locals.user?.id);
	if (!playlist) throw error(404, 'Playlist not found');
	return {
		seo: pageSeo({
			title: `${playlist.title} playlist by @${playlist.owner_handle}`,
			description:
				playlist.description ||
				`Listen to ${playlist.title}, a playlist by @${playlist.owner_handle} on Afterhour.`,
			path: `/playlists/${encodeURIComponent(playlist.id)}`,
			type: 'music.playlist',
			noindex: playlist.visibility !== 'public',
			jsonLd: [
				breadcrumbStructuredData(url.origin, [
					{ name: 'Home', path: '/' },
					{ name: 'Playlists', path: '/playlists' },
					{ name: playlist.title, path: `/playlists/${playlist.id}` }
				])
			]
		}),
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
			return fail(errorStatus(err), { error: (err as Error).message });
		}
		throw redirect(303, `/playlists/${params.id}`);
	}
};
