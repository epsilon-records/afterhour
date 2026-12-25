import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiError, apiErrorFrom, parseJsonBody, resolveActor } from '$lib/server/api';
import { enforceWriteLimit } from '$lib/server/agentPolicy';
import { attachCoauthors, parseCoauthorsInput } from '$lib/server/provenance';

export const POST: RequestHandler = async (event) => {
	try {
		const db = await getDb();
		const actor = await resolveActor(db, event);
		if (!actor) return apiError('Authentication required', 401);
		const post = (await db
			.prepare('SELECT id, author_id FROM posts WHERE id = ? AND hidden_at IS NULL')
			.get(event.params.id)) as { id: string; author_id: string } | undefined;
		if (!post) return apiError('Post not found', 404);
		if (post.author_id !== actor.id) {
			return apiError('Only the post author can add co-authors', 403);
		}

		await enforceWriteLimit(db, 'coauthor', actor.id);
		const body = await parseJsonBody(event.request);
		const entries = Array.isArray(body.coauthors)
			? body.coauthors
			: [{ handle: body.handle, role: body.role, contribution: body.contribution }];
		const parsed = parseCoauthorsInput(entries);
		if (!parsed.length) return apiError('At least one valid co-author is required', 400);

		const coauthors = await attachCoauthors(db, post.id, actor.id, parsed);
		return json({ ok: true, post_id: post.id, coauthors }, { status: 201 });
	} catch (err) {
		return apiErrorFrom(err);
	}
};
