import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { linkedHandles } from '$lib/server/identity';
import { nextPageUrl, pageParams } from '$lib/server/paging';
import {
	ACTIVITY_JSON_CONTENT_TYPE,
	federationOffResponse,
	listPublicPosts,
	serializeCollection,
	serializePostNote
} from '$lib/server/federation';

export const GET: RequestHandler = async ({ url }) => {
	const off = federationOffResponse();
	if (off) return off;
	const db = await getDb();
	const authorHandle =
		url.searchParams.get('author') || url.searchParams.get('handle') || undefined;
	const {
		items: posts,
		next,
		total
	} = await listPublicPosts(db, { authorHandle, ...pageParams(url) });
	const linked = await linkedHandles(
		db,
		posts.map((post) => post.handle)
	);
	return json(
		serializeCollection(
			posts.map((post) => serializePostNote(post, { origin: url.origin, linked })),
			{
				id: `${url.origin}/api/v1/federation/posts`,
				name: authorHandle
					? `Public posts by @${authorHandle.replace(/^@/, '')}`
					: 'Public Afterhour posts',
				summary: 'Only public posts are exported. Private posts are never included.',
				totalItems: total,
				next: nextPageUrl(url, next)
			}
		),
		{ headers: { 'content-type': ACTIVITY_JSON_CONTENT_TYPE } }
	);
};
