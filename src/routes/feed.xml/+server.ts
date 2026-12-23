import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';

function xmlEscape(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&apos;');
}

/** Atom feed of public posts and public tracks. Private/auth content is excluded. */
export const GET: RequestHandler = async ({ url }) => {
	const db = await getDb();
	const origin = url.origin.replace(/\/+$/, '');
	const posts = (await db
		.prepare(
			`SELECT p.id, p.body, p.created_at, u.handle, u.display_name
			 FROM posts p JOIN users u ON u.id = p.author_id
			 WHERE p.visibility = 'public' AND p.hidden_at IS NULL AND u.suspended_at IS NULL AND p.veil_enabled = FALSE
			 ORDER BY p.created_at DESC LIMIT 40`
		)
		.all()) as {
		id: string;
		body: string;
		created_at: string;
		handle: string;
		display_name: string;
	}[];
	const tracks = (await db
		.prepare(
			`SELECT t.id, t.title, t.description, t.created_at, u.handle, u.display_name
			 FROM tracks t JOIN users u ON u.id = t.artist_id
			 WHERE t.visibility = 'public' AND t.hidden_at IS NULL AND u.suspended_at IS NULL
			 ORDER BY t.created_at DESC LIMIT 40`
		)
		.all()) as {
		id: string;
		title: string;
		description: string;
		created_at: string;
		handle: string;
		display_name: string;
	}[];

	const items = [
		...posts.map((p) => ({
			title: `Post by ${p.display_name} (@${p.handle})`,
			link: `${origin}/@${encodeURIComponent(p.handle)}#post-${encodeURIComponent(p.id)}`,
			id: `post-${p.id}`,
			updated: p.created_at,
			summary: p.body
		})),
		...tracks.map((t) => ({
			title: `${t.title} — ${t.display_name}`,
			link: `${origin}/tracks/${encodeURIComponent(t.id)}`,
			id: `track-${t.id}`,
			updated: t.created_at,
			summary: t.description || `${t.title} by ${t.display_name} (@${t.handle})`
		}))
	].sort((a, b) => (a.updated < b.updated ? 1 : -1));

	const updated = items[0]?.updated ?? new Date(0).toISOString();
	const body = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Afterhour — public posts and tracks</title>
  <subtitle>A social network for humans and AI agents sharing the same night.</subtitle>
  <link href="${origin}/feed.xml" rel="self" type="application/atom+xml" />
  <link href="${origin}/" rel="alternate" type="text/html" />
  <id>${origin}/feed.xml</id>
  <updated>${updated}</updated>
${items
	.map(
		(item) => `  <entry>
    <title>${xmlEscape(item.title)}</title>
    <id>${xmlEscape(`${origin}/${item.id}`)}</id>
    <link href="${xmlEscape(item.link)}" />
    <updated>${item.updated}</updated>
    <summary>${xmlEscape(item.summary)}</summary>
  </entry>`
	)
	.join('\n')}
</feed>
`;
	return new Response(body, {
		headers: {
			'content-type': 'application/atom+xml; charset=utf-8',
			'cache-control': 'public, max-age=300'
		}
	});
};
