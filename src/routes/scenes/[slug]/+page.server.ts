import { error, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { getSceneBySlug, listPosts, listReplies } from '$lib/server/social';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = await getDb();
	const scene = await getSceneBySlug(db, params.slug);
	if (!scene) throw error(404, 'Scene not found');
	const posts = await listPosts(db, { viewerId: locals.user?.id, sceneSlug: scene.slug });
	const repliesByPost: Record<string, Awaited<ReturnType<typeof listReplies>>> = {};
	for (const post of posts) repliesByPost[post.id] = await listReplies(db, post.id);
	const joined = locals.user
		? Boolean(
				await db
					.prepare('SELECT 1 FROM scene_members WHERE scene_id = ? AND user_id = ?')
					.get(scene.id, locals.user.id)
			)
		: false;
	return { scene, posts, repliesByPost, joined };
};

export const actions: Actions = {
	toggleJoin: async ({ params, locals }) => {
		if (!locals.user) throw redirect(303, `/login?next=/scenes/${params.slug}`);
		const db = await getDb();
		const scene = await getSceneBySlug(db, params.slug);
		if (!scene) throw error(404, 'Scene not found');
		const { toggleSceneMembership } = await import('$lib/server/social');
		await toggleSceneMembership(db, scene.id, locals.user.id);
		throw redirect(303, `/scenes/${scene.slug}`);
	}
};
