import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { getProfileByHandle, listFollowers } from '$lib/server/social';
import { pageSeo } from '$lib/seo';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = await getDb();
	const profile = await getProfileByHandle(db, params.handle);
	if (!profile) throw error(404, 'Profile not found');
	const people = await listFollowers(db, profile.id);
	return {
		seo: pageSeo({
			title: `@${profile.handle} followers`,
			description: `People following @${profile.handle} (${profile.display_name}) on Afterhour.`,
			path: `/u/${encodeURIComponent(profile.handle)}/followers`
		}),
		profile,
		people,
		viewerId: locals.user?.id ?? null
	};
};
