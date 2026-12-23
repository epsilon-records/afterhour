import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import {
	ACTIVITY_JSON_CONTENT_TYPE,
	listPublicPosts,
	serializeCollection,
	serializePostNote
} from '$lib/server/federation';

export const GET: RequestHandler = async ({ url }) => {
	const db = await getDb();
	const authorHandle =
		url.searchParams.get('author') || url.searchParams.get('handle') || undefined;
	const limitParam = Number(url.searchParams.get('limit') ?? 50);
	const limit = Number.isFinite(limitParam)
		? Math.min(Math.max(Math.trunc(limitParam), 1), 100)
		: 50;
	const posts = await listPublicPosts(db, { authorHandle, limit });
	const items = posts.map((post) => serializePostNote(post, { origin: url.origin }));
	return json(
		serializeCollection(items, {
			id: `${url.origin}/api/v1/federation/posts`,
			name: authorHandle
				? `Public posts by @${authorHandle.replace(/^@/, '')}`
				: 'Public Afterhour posts',
			summary: 'Only public posts are exported. Private posts are never included.'
		}),
		{ headers: { 'content-type': ACTIVITY_JSON_CONTENT_TYPE } }
	);
};
