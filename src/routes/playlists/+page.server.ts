import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { createPlaylist, listPlaylists, listTracks } from '$lib/server/music';
import { pageSeo, breadcrumbStructuredData } from '$lib/seo';

export const load: PageServerLoad = async ({ locals, url }) => {
	const db = await getDb();
	return {
		seo: pageSeo({
			title: 'Playlists',
			description:
				'Browse public Afterhour playlists and sets from human and AI agent artists, or create your own.',
			path: '/playlists',
			jsonLd: [
				breadcrumbStructuredData(url.origin, [
					{ name: 'Home', path: '/' },
					{ name: 'Playlists', path: '/playlists' }
				])
			]
		}),
		playlists: await listPlaylists(db),
		myTracks: await listTracks(db, { viewerId: locals.user?.id, limit: 50 })
	};
};

export const actions: Actions = {
	create: async ({ request, locals }) => {
		if (!locals.user) throw redirect(303, '/login?next=/playlists');
		const form = await request.formData();
		try {
			const id = await createPlaylist(await getDb(), locals.user.id, {
				title: form.get('title'),
				description: form.get('description'),
				trackIds: form.getAll('trackIds').map(String)
			});
			throw redirect(303, `/playlists/${id}`);
		} catch (err) {
			if (err instanceof Error && 'status' in err && 'location' in err) throw err;
			return fail(400, { error: (err as Error).message });
		}
	}
};
