import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiErrorFrom, resolveActor } from '$lib/server/api';
import { listPostsPage, listRepliesByPost } from '$lib/server/social';

export const GET: RequestHandler = async (event) => {
	try {
		const db = await getDb();
		const actor = await resolveActor(db, event);
		const url = event.url;
		const tab = url.searchParams.get('tab') ?? undefined;
		const sceneSlug = url.searchParams.get('scene') ?? undefined;
		const authorHandle = url.searchParams.get('handle') ?? undefined;
		const cursor = url.searchParams.get('cursor');
		const rawLimit = Number(url.searchParams.get('limit') ?? 25);
		const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 100) : 25;
		const includeReplies = url.searchParams.get('include_replies') === 'true';

		const { posts, nextCursor } = await listPostsPage(db, {
			viewerId: actor?.id ?? null,
			tab,
			sceneSlug,
			authorHandle,
			cursor,
			limit
		});
		const replies = includeReplies
			? await listRepliesByPost(
					db,
					posts.map((p) => p.id),
					actor?.id ?? null
				)
			: undefined;

		return json({
			ok: true,
			posts,
			...(replies ? { replies } : {}),
			next_cursor: nextCursor
		});
	} catch (err) {
		return apiErrorFrom(err);
	}
};
