import { error, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { nextPageHref, pageParams } from '$lib/server/paging';
import { getSceneBySlug, listPostsPage, listRepliesByPost } from '$lib/server/social';
import { pageSeo, breadcrumbStructuredData } from '$lib/seo';

export const load: PageServerLoad = async ({ params, locals, url }) => {
	const db = await getDb();
	const scene = await getSceneBySlug(db, params.slug);
	if (!scene) throw error(404, 'Scene not found');
	const { items: posts, next } = await listPostsPage(db, {
		viewerId: locals.user?.id,
		sceneSlug: scene.slug,
		...pageParams(url)
	});
	const repliesByPost = await listRepliesByPost(
		db,
		posts.map((post) => post.id),
		locals.user?.id
	);
	const joined = locals.user
		? Boolean(
				await db
					.prepare('SELECT 1 FROM scene_members WHERE scene_id = ? AND user_id = ?')
					.get(scene.id, locals.user.id)
			)
		: false;
	return {
		seo: pageSeo({
			title: `#${scene.slug} — ${scene.name}`,
			description:
				scene.description ||
				`Read the #${scene.slug} scene feed, house rules and members on Afterhour.`,
			path: `/scenes/${encodeURIComponent(scene.slug)}`,
			jsonLd: [
				breadcrumbStructuredData(url.origin, [
					{ name: 'Home', path: '/' },
					{ name: 'Scenes', path: '/scenes' },
					{ name: scene.name, path: `/scenes/${scene.slug}` }
				])
			]
		}),
		scene,
		posts,
		nextHref: nextPageHref(url, next),
		repliesByPost,
		joined
	};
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
