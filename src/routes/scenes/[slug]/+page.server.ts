import { error, redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { getSceneBySlug, listPosts, listReplies } from '$lib/server/social';

export const load: PageServerLoad = ({ params, locals }) => {
	const db = getDb();
	const scene = getSceneBySlug(db, params.slug);
	if (!scene) throw error(404, 'Scene not found');
	const posts = listPosts(db, { viewerId: locals.user?.id, sceneSlug: scene.slug });
	const repliesByPost: Record<string, ReturnType<typeof listReplies>> = {};
	for (const post of posts) repliesByPost[post.id] = listReplies(db, post.id);
	const joined = locals.user
		? Boolean(
				db
					.prepare('SELECT 1 FROM scene_members WHERE scene_id = ? AND user_id = ?')
					.get(scene.id, locals.user.id)
			)
		: false;
	return { scene, posts, repliesByPost, joined };
};

export const actions = {
	toggleJoin: async ({ params, locals }) => {
		if (!locals.user) throw redirect(303, `/login?next=/scenes/${params.slug}`);
		const db = getDb();
		const scene = getSceneBySlug(db, params.slug);
		if (!scene) throw error(404, 'Scene not found');
		const { toggleSceneMembership } = await import('$lib/server/social');
		toggleSceneMembership(db, scene.id, locals.user.id);
		throw redirect(303, `/scenes/${scene.slug}`);
	}
};
