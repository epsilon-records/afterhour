import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import {
	ACTIVITY_JSON_CONTENT_TYPE,
	getPublicPost,
	serializePostNote
} from '$lib/server/federation';

export const GET: RequestHandler = async ({ params, url }) => {
	const db = await getDb();
	const post = await getPublicPost(db, params.id);
	if (!post) return json({ error: 'Post not found' }, { status: 404 });
	return json(serializePostNote(post, { origin: url.origin }), {
		headers: { 'content-type': ACTIVITY_JSON_CONTENT_TYPE }
	});
};
