import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { getProfileByHandle, listFollowers } from '$lib/server/social';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = await getDb();
	const profile = await getProfileByHandle(db, params.handle);
	if (!profile) throw error(404, 'Profile not found');
	return {
		profile,
		people: await listFollowers(db, profile.id),
		viewerId: locals.user?.id ?? null
	};
};
