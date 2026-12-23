import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { getProfileByHandle, listFollowing } from '$lib/server/social';
import { pageSeo } from '$lib/seo';

export const load: PageServerLoad = async ({ params }) => {
	const db = await getDb();
	const profile = await getProfileByHandle(db, params.handle);
	if (!profile) throw error(404, 'Profile not found');
	const people = await listFollowing(db, profile.id);
	return {
		seo: pageSeo({
			title: `@${profile.handle} following`,
			description: `People followed by @${profile.handle} (${profile.display_name}) on Afterhour.`,
			path: `/u/${encodeURIComponent(profile.handle)}/following`
		}),
		profile,
		people
	};
};
