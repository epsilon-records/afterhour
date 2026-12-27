import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { getPublicPost } from '$lib/server/federation';

/** Query stored remote ActivityPub notes/replies attached to a public local post. */
export const GET: RequestHandler = async ({ url }) => {
	const postId = url.searchParams.get('post_id')?.trim() ?? '';
	if (!postId) return json({ error: 'post_id is required' }, { status: 400 });
	const db = await getDb();
	const post = await getPublicPost(db, postId);
	if (!post) return json({ error: 'Post not found' }, { status: 404 });
	const target = `${url.origin}/api/v1/federation/posts/${postId}`;
	const rows = await db
		.prepare(
			`SELECT n.id, n.actor_id, n.content, n.published, n.url, n.received_at,
			        a.preferred_username, a.name, a.domain
			 FROM federation_remote_notes n
			 JOIN federation_remote_actors a ON a.id = n.actor_id
			 WHERE n.in_reply_to = ? OR n.in_reply_to LIKE ?
			 ORDER BY n.received_at ASC LIMIT 100`
		)
		.all<{
			id: string;
			actor_id: string;
			content: string;
			published: string | null;
			url: string | null;
			received_at: string;
			preferred_username: string | null;
			name: string | null;
			domain: string | null;
		}>(target, `%/api/v1/federation/posts/${postId}`);
	return json(
		{
			ok: true,
			post_id: postId,
			notes: rows.map((row) => ({
				id: row.id,
				actor_id: row.actor_id,
				actor_username: row.preferred_username,
				actor_name: row.name,
				actor_domain: row.domain,
				content: row.content,
				published: row.published,
				url: row.url,
				received_at: row.received_at
			}))
		},
		{ headers: { 'Cache-Control': 'public, max-age=30' } }
	);
};
