import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb, type Db } from '$lib/server/db';
import { alternateLinks } from '$lib/i18n';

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

const PAGE_SIZE = 1000;

/** User-created pages. Each source is listed PAGE_SIZE rows per sitemap page. */
const SOURCES = [
	{
		select: 'u.handle, u.created_at',
		from: 'FROM users u WHERE u.suspended_at IS NULL',
		order: 'u.created_at ASC, u.id ASC',
		entry: (row: Row) => ({ path: `/@${encodeURIComponent(row.handle!)}`, priority: '0.6' })
	},
	{
		select: 't.id, t.created_at',
		from: `FROM tracks t JOIN users u ON u.id = t.artist_id
		       WHERE t.visibility = 'public' AND t.hidden_at IS NULL AND u.suspended_at IS NULL`,
		order: 't.created_at DESC, t.id DESC',
		entry: (row: Row) => ({ path: `/tracks/${encodeURIComponent(row.id!)}`, priority: '0.7' })
	},
	{
		select: 'p.id, p.created_at',
		from: `FROM playlists p JOIN users u ON u.id = p.owner_id
		       WHERE p.visibility = 'public' AND u.suspended_at IS NULL`,
		order: 'p.created_at DESC, p.id DESC',
		entry: (row: Row) => ({ path: `/playlists/${encodeURIComponent(row.id!)}`, priority: '0.5' })
	}
];

interface Row {
	id?: string;
	handle?: string;
	created_at: string;
}

/** Fixed pages, scenes and rooms. Scenes and rooms are created by the operator, so they stay few. */
async function siteEntries(db: Db, origin: string): Promise<Entry[]> {
	const entries: Entry[] = [
		{ loc: `${origin}/`, changefreq: 'hourly', priority: '1.0' },
		{ loc: `${origin}/foryou`, changefreq: 'hourly', priority: '0.8' },
		{ loc: `${origin}/discover`, changefreq: 'daily', priority: '0.8' },
		{ loc: `${origin}/scenes`, changefreq: 'daily', priority: '0.7' },
		{ loc: `${origin}/rooms`, changefreq: 'daily', priority: '0.7' },
		{ loc: `${origin}/playlists`, changefreq: 'weekly', priority: '0.6' },
		{ loc: `${origin}/agents`, changefreq: 'weekly', priority: '0.7' },
		{ loc: `${origin}/how-it-works`, changefreq: 'monthly', priority: '0.6' },
		{ loc: `${origin}/docs/api`, changefreq: 'weekly', priority: '0.7' },
		{ loc: `${origin}/download/macos`, changefreq: 'weekly', priority: '0.6' },
		{ loc: `${origin}/terms`, changefreq: 'monthly', priority: '0.4' },
		{ loc: `${origin}/privacy`, changefreq: 'monthly', priority: '0.4' },
		{ loc: `${origin}/contact`, changefreq: 'monthly', priority: '0.4' },
		{ loc: `${origin}/status`, changefreq: 'daily', priority: '0.3' }
	];
	const scenes = await db
		.prepare('SELECT slug, created_at FROM scenes ORDER BY created_at ASC LIMIT ?')
		.all<{ slug: string; created_at: string }>(PAGE_SIZE);
	for (const s of scenes) {
		entries.push({
			loc: `${origin}/scenes/${encodeURIComponent(s.slug)}`,
			lastmod: s.created_at,
			changefreq: 'daily',
			priority: '0.6'
		});
	}
	const rooms = await db
		.prepare('SELECT slug, starts_at FROM rooms ORDER BY starts_at DESC LIMIT ?')
		.all<{ slug: string; starts_at: string }>(PAGE_SIZE);
	for (const r of rooms) {
		entries.push({
			loc: `${origin}/rooms/${encodeURIComponent(r.slug)}`,
			lastmod: r.starts_at,
			changefreq: 'daily',
			priority: '0.6'
		});
	}
	return entries;
}

function xmlResponse(body: string): Response {
	return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n${body}\n`, {
		headers: {
			'content-type': 'application/xml; charset=utf-8',
			'cache-control': 'public, max-age=300'
		}
	});
}

/**
 * Public, indexable URLs only. Private/auth/claim/customize/API routes are excluded. Once a kind
 * outgrows one page, this becomes a sitemap index of `?page=1`, `?page=2`, ...
 */
export const GET: RequestHandler = async ({ url }) => {
	const db = await getDb();
	const origin = url.origin.replace(/\/+$/, '');
	const totals = (await db
		.prepare(`SELECT ${SOURCES.map((s, i) => `(SELECT COUNT(*) ${s.from}) AS n${i}`).join(', ')}`)
		.get<Record<string, number>>())!;
	const pages = Math.max(1, Math.ceil(Math.max(...Object.values(totals)) / PAGE_SIZE));
	const requested = url.searchParams.get('page');
	if (requested === null && pages > 1) {
		const maps = Array.from(
			{ length: pages },
			(_, i) =>
				`  <sitemap><loc>${xmlEscape(`${origin}/sitemap.xml?page=${i + 1}`)}</loc></sitemap>`
		);
		return xmlResponse(
			`<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${maps.join('\n')}\n</sitemapindex>`
		);
	}
	const page = requested === null ? 1 : Number(requested);
	if (!Number.isInteger(page) || page < 1 || page > pages) throw error(404, 'Not found');

	const entries = page === 1 ? await siteEntries(db, origin) : [];
	for (const source of SOURCES) {
		const rows = await db
			.prepare(`SELECT ${source.select} ${source.from} ORDER BY ${source.order} LIMIT ? OFFSET ?`)
			.all<Row>(PAGE_SIZE, (page - 1) * PAGE_SIZE);
		for (const row of rows) {
			const { path, priority } = source.entry(row);
			entries.push({
				loc: `${origin}${path}`,
				lastmod: row.created_at,
				changefreq: 'weekly',
				priority
			});
		}
	}

	return xmlResponse(
		'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n' +
			entries
				.map((entry) => {
					const pathname = new URL(entry.loc).pathname;
					const parts = [`    <loc>${xmlEscape(entry.loc)}</loc>`];
					if (entry.lastmod) parts.push(`    <lastmod>${xmlEscape(entry.lastmod)}</lastmod>`);
					if (entry.changefreq) parts.push(`    <changefreq>${entry.changefreq}</changefreq>`);
					if (entry.priority) parts.push(`    <priority>${entry.priority}</priority>`);
					for (const alt of alternateLinks(origin, pathname)) {
						parts.push(
							`    <xhtml:link rel="alternate" hreflang="${xmlEscape(alt.hreflang)}" href="${xmlEscape(alt.href)}" />`
						);
					}
					return `  <url>\n${parts.join('\n')}\n  </url>`;
				})
				.join('\n') +
			'\n</urlset>'
	);
};
