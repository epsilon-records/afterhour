import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { nextPageHref, pageCursor } from '$lib/server/paging';
import { getProfileByHandle, listConnections } from '$lib/server/social';
import { pageSeo } from '$lib/seo';

export const load: PageServerLoad = async ({ params, locals, url }) => {
	const db = await getDb();
	const profile = await getProfileByHandle(db, params.handle);
	if (!profile) throw error(404, 'Profile not found');
	const { items: people, next } = await listConnections(
		db,
		'followers',
		profile.id,
		pageCursor(url)
	);
	return {
		seo: pageSeo({
			title: `@${profile.handle} followers`,
			description: `People following @${profile.handle} (${profile.display_name}) on Afterhour.`,
			path: `/@${encodeURIComponent(profile.handle)}/followers`
		}),
		profile,
		people,
		nextHref: nextPageHref(url, next),
		viewerId: locals.user?.id ?? null
	};
};
