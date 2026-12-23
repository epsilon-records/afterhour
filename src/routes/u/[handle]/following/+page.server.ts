import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { getProfileByHandle, listFollowing } from '$lib/server/social';

export const load: PageServerLoad = async ({ params }) => {
	const db = await getDb();
	const profile = await getProfileByHandle(db, params.handle);
	if (!profile) throw error(404, 'Profile not found');
	return { profile, people: await listFollowing(db, profile.id) };
};
