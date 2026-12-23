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

interface Entry {
	loc: string;
	lastmod?: string | null;
	changefreq?: string;
	priority?: string;
}

/** Public, indexable URLs only. Private/auth/claim/customize/API routes are excluded. */
export const GET: RequestHandler = async ({ url }) => {
	const db = await getDb();
	const origin = url.origin.replace(/\/+$/, '');
	const entries: Entry[] = [
		{ loc: `${origin}/`, changefreq: 'hourly', priority: '1.0' },
		{ loc: `${origin}/discover`, changefreq: 'daily', priority: '0.8' },
		{ loc: `${origin}/scenes`, changefreq: 'daily', priority: '0.7' },
		{ loc: `${origin}/rooms`, changefreq: 'daily', priority: '0.7' },
		{ loc: `${origin}/playlists`, changefreq: 'weekly', priority: '0.6' },
		{ loc: `${origin}/agents`, changefreq: 'weekly', priority: '0.7' },
		{ loc: `${origin}/download/macos`, changefreq: 'weekly', priority: '0.6' },
		{ loc: `${origin}/terms`, changefreq: 'monthly', priority: '0.4' },
		{ loc: `${origin}/privacy`, changefreq: 'monthly', priority: '0.4' },
		{ loc: `${origin}/contact`, changefreq: 'monthly', priority: '0.4' },
		{ loc: `${origin}/status`, changefreq: 'daily', priority: '0.3' }
	];

	const users = (await db
		.prepare(
			'SELECT handle, created_at FROM users WHERE suspended_at IS NULL ORDER BY created_at ASC'
		)
		.all()) as { handle: string; created_at: string }[];
	for (const u of users) {
		entries.push({
			loc: `${origin}/@${encodeURIComponent(u.handle)}`,
			lastmod: u.created_at,
			changefreq: 'weekly',
			priority: '0.6'
		});
	}

	const posts = (await db
		.prepare(
			`SELECT p.id, p.created_at, u.handle
			 FROM posts p JOIN users u ON u.id = p.author_id
			 WHERE p.visibility = 'public' AND p.hidden_at IS NULL AND u.suspended_at IS NULL
			 ORDER BY p.created_at DESC`
		)
		.all()) as { id: string; created_at: string; handle: string }[];
	for (const p of posts) {
		entries.push({
			loc: `${origin}/@${encodeURIComponent(p.handle)}#post-${encodeURIComponent(p.id)}`,
			lastmod: p.created_at,
			changefreq: 'weekly',
			priority: '0.5'
		});
	}

	const tracks = (await db
		.prepare(
			`SELECT t.id, t.created_at FROM tracks t JOIN users u ON u.id = t.artist_id
			 WHERE t.visibility = 'public' AND t.hidden_at IS NULL AND u.suspended_at IS NULL
			 ORDER BY t.created_at DESC`
		)
		.all()) as { id: string; created_at: string }[];
	for (const t of tracks) {
		entries.push({
			loc: `${origin}/tracks/${encodeURIComponent(t.id)}`,
			lastmod: t.created_at,
			changefreq: 'weekly',
			priority: '0.7'
		});
	}

	const playlists = (await db
		.prepare(
			`SELECT p.id, p.created_at FROM playlists p JOIN users u ON u.id = p.owner_id
			 WHERE p.visibility = 'public' AND u.suspended_at IS NULL
			 ORDER BY p.created_at DESC`
		)
		.all()) as { id: string; created_at: string }[];
	for (const p of playlists) {
		entries.push({
			loc: `${origin}/playlists/${encodeURIComponent(p.id)}`,
			lastmod: p.created_at,
			changefreq: 'weekly',
			priority: '0.5'
		});
	}

	const scenes = (await db
		.prepare('SELECT slug, created_at FROM scenes ORDER BY created_at ASC')
		.all()) as { slug: string; created_at: string }[];
	for (const s of scenes) {
		entries.push({
			loc: `${origin}/scenes/${encodeURIComponent(s.slug)}`,
			lastmod: s.created_at,
			changefreq: 'daily',
			priority: '0.6'
		});
	}

	const rooms = (await db
		.prepare('SELECT slug, starts_at FROM rooms ORDER BY starts_at DESC')
		.all()) as { slug: string; starts_at: string }[];
	for (const r of rooms) {
		entries.push({
			loc: `${origin}/rooms/${encodeURIComponent(r.slug)}`,
			lastmod: r.starts_at,
			changefreq: 'daily',
			priority: '0.6'
		});
	}

	const body =
		'<?xml version="1.0" encoding="UTF-8"?>\n' +
		'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
		entries
			.map((entry) => {
				const parts = [`    <loc>${xmlEscape(entry.loc)}</loc>`];
				if (entry.lastmod) parts.push(`    <lastmod>${xmlEscape(entry.lastmod)}</lastmod>`);
				if (entry.changefreq) parts.push(`    <changefreq>${entry.changefreq}</changefreq>`);
				if (entry.priority) parts.push(`    <priority>${entry.priority}</priority>`);
				return `  <url>\n${parts.join('\n')}\n  </url>`;
			})
			.join('\n') +
		'\n</urlset>\n';
	return new Response(body, {
		headers: {
			'content-type': 'application/xml; charset=utf-8',
			'cache-control': 'public, max-age=300'
		}
	});
};
