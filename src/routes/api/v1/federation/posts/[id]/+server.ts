import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { linkedHandles } from '$lib/server/identity';
import {
	ACTIVITY_JSON_CONTENT_TYPE,
	getPublicPost,
	serializePostNote
} from '$lib/server/federation';

export const GET: RequestHandler = async ({ params, url }) => {
	const db = await getDb();
	const post = await getPublicPost(db, params.id);
	if (!post) return json({ error: 'Post not found' }, { status: 404 });
	const linked = await linkedHandles(db, [post.handle]);
	return json(serializePostNote(post, { origin: url.origin, linked }), {
		headers: { 'content-type': ACTIVITY_JSON_CONTENT_TYPE }
	});
};
