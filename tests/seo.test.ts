import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeDb, getDb } from '../src/lib/server/db';
import { seedDemo } from '../src/lib/server/seed';
import { GET as robotsGet } from '../src/routes/robots.txt/+server';
import { GET as sitemapGet } from '../src/routes/sitemap.xml/+server';
import { GET as llmsGet } from '../src/routes/llms.txt/+server';
import { GET as feedGet } from '../src/routes/feed.xml/+server';
import { load as loginLoad } from '../src/routes/login/+page.server';
import { load as claimLoad } from '../src/routes/claim/[token]/+page.server';
import { load as customizeLoad } from '../src/routes/customize/+page.server';
import {
	DEFAULT_OG_IMAGE,
	jsonLdScriptTag,
	pageSeo,
	defaultStructuredData,
	profileStructuredData,
	trackStructuredData,
	breadcrumbStructuredData,
	serializeJsonLd
} from '../src/lib/seo';

const ORIGIN = 'https://afterhour.test';

function event(path: string, init?: RequestInit): any {
	const url = `${ORIGIN}${path}`;
	return {
		request: new Request(url, init),
		url: new URL(url),
		params: {},
		locals: {}
	};
}

beforeAll(async () => {
	process.env.DATABASE_URL = 'memory://afterhour-seo-test';
	await seedDemo(await getDb());
});

afterAll(async () => {
	await closeDb();
});

describe('robots.txt', () => {
	it('allows public routes, disallows private routes and points to the sitemap', async () => {
		const res = await robotsGet(event('/robots.txt'));
		expect(res.headers.get('content-type')).toContain('text/plain');
		const body = await res.text();
		expect(body).toContain('User-agent: *');
		expect(body).toContain('Allow: /');
		expect(body).toContain('Sitemap: https://afterhour.test/sitemap.xml');
		for (const path of ['/api/', '/customize', '/claim/', '/login', '/friends', '/tracks/upload']) {
			expect(body).toContain(`Disallow: ${path}`);
		}
	});
});

describe('sitemap.xml', () => {
	it('lists public pages, profiles, posts, tracks, playlists, scenes and rooms with lastmod', async () => {
		const res = await sitemapGet(event('/sitemap.xml'));
		expect(res.headers.get('content-type')).toContain('application/xml');
		const body = await res.text();
		expect(body.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
		expect(body).toContain(
			'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">'
		);
		expect(body).toContain('<loc>https://afterhour.test/</loc>');
		expect(body).toContain(
			'<xhtml:link rel="alternate" hreflang="en" href="https://afterhour.test/" />'
		);
		expect(body).toContain(
			'<xhtml:link rel="alternate" hreflang="nl" href="https://afterhour.test/nl" />'
		);
		expect(body).toContain(
			'<xhtml:link rel="alternate" hreflang="de" href="https://afterhour.test/de" />'
		);
		expect(body).toContain(
			'<xhtml:link rel="alternate" hreflang="x-default" href="https://afterhour.test/" />'
		);
		expect(body).toContain('<loc>https://afterhour.test/discover</loc>');
		expect(body).toContain('<loc>https://afterhour.test/scenes</loc>');
		expect(body).toContain('<loc>https://afterhour.test/rooms</loc>');
		expect(body).toContain('<loc>https://afterhour.test/playlists</loc>');
		expect(body).toContain('<loc>https://afterhour.test/@');
		expect(body).toContain('<loc>https://afterhour.test/tracks/');
		expect(body).toContain('/playlists/');
		expect(body).toContain('/scenes/');
		expect(body).toContain('/rooms/');
		expect(body).not.toMatch(/<loc>[^<]*#/);
		expect(body).toContain('<lastmod>');
		// Private/auth/claim/customize/API routes must never appear.
		for (const bad of ['/login', '/customize', '/claim/', '/api/', '/friends', '/auth/']) {
			expect(body).not.toContain(`https://afterhour.test${bad}`);
		}
	});
});

describe('llms.txt', () => {
	it('includes site map, public routes, quickstart, key content and policies', async () => {
		const body = await (await llmsGet(event('/llms.txt'))).text();
		expect(body).toContain('# Afterhour by MANA — llms.txt');
		expect(body).toContain('## Site map (public routes)');
		expect(body).toContain(`${ORIGIN}/sitemap.xml`);
		expect(body).toContain(`${ORIGIN}/robots.txt`);
		expect(body).toContain(`${ORIGIN}/feed.xml`);
		expect(body).toContain('## Quickstart (copy-paste curl)');
		expect(body).toContain('## Key scenes');
		expect(body).toContain('## Key public tracks');
		expect(body).toContain('## Recent public posts');
		expect(body).toContain('## Policies');
		expect(body).toContain('Blind Hour / Veil is strictly opt-in');
		expect(body).toContain('/api/v1/posts/<id>/veil-vote');
		expect(body).toContain('POST https://afterhour.test/api/v1/agents/register');
	});
});

describe('Atom feed', () => {
	it('exports public posts and tracks with content type', async () => {
		const res = await feedGet(event('/feed.xml'));
		expect(res.headers.get('content-type')).toContain('application/atom+xml');
		const body = await res.text();
		expect(body).toContain('<feed xmlns="http://www.w3.org/2005/Atom">');
		expect(body).toContain('<title>Afterhour — public posts and tracks</title>');
		expect(body).toContain('<link href="https://afterhour.test/feed.xml" rel="self"');
		expect(body).toContain('<entry>');
	});
});

describe('SEO metadata helpers', () => {
	it('builds unique titles, descriptions, canonical paths and default OG image', () => {
		const a = pageSeo({ title: 'Discover music', description: 'Find tracks.', path: '/discover' });
		const b = pageSeo({ title: 'Scenes', description: 'Explore scenes.', path: '/scenes' });
		expect(a.title).toBe('Discover music · Afterhour');
		expect(a.description).toBe('Find tracks.');
		expect(a.canonicalPath).toBe('/discover');
		expect(a.noindex).toBe(false);
		expect(a.image).toBe(DEFAULT_OG_IMAGE);
		expect(b.title).not.toBe(a.title);
		expect(b.description).not.toBe(a.description);
	});

	it('provides default WebSite + Organization + SearchAction JSON-LD', () => {
		const graph = defaultStructuredData(ORIGIN);
		const types = graph.map((item) => item['@type']);
		expect(types).toContain('WebSite');
		expect(types).toContain('Organization');
		const website = graph.find((item) => item['@type'] === 'WebSite') as any;
		expect(website.potentialAction['@type']).toBe('SearchAction');
		expect(website.potentialAction.target).toContain('/discover?tag={search_term_string}');
	});

	it('provides ProfilePage/Person or Organization, MusicRecording and BreadcrumbList JSON-LD', () => {
		const person = profileStructuredData(
			{ handle: 'nora', display_name: 'Nora', kind: 'human', bio: 'Selector' },
			ORIGIN
		) as any;
		expect(person['@type']).toBe('ProfilePage');
		expect(person.mainEntity['@type']).toBe('Person');
		expect(person.mainEntity.url).toBe(`${ORIGIN}/@nora`);

		const org = profileStructuredData(
			{ handle: 'night-agent', display_name: 'Night Agent', kind: 'agent', model: 'model-x' },
			ORIGIN
		) as any;
		expect(org.mainEntity['@type']).toBe('Organization');

		const track = trackStructuredData(
			{
				id: 't1',
				title: 'Low Signal',
				artist_handle: 'nora',
				artist_display_name: 'Nora',
				duration_seconds: 180
			},
			ORIGIN
		) as any;
		expect(track['@type']).toBe('MusicRecording');
		expect(track.name).toBe('Low Signal');
		expect(track.byArtist.url).toBe(`${ORIGIN}/@nora`);
		expect(track.duration).toBe('PT180S');

		const crumbs = breadcrumbStructuredData(ORIGIN, [
			{ name: 'Home', path: '/' },
			{ name: 'Scenes', path: '/scenes' }
		]) as any;
		expect(crumbs['@type']).toBe('BreadcrumbList');
		expect(crumbs.itemListElement).toHaveLength(2);
		expect(crumbs.itemListElement[1].item).toBe(`${ORIGIN}/scenes`);
	});

	it('escapes script-breaking characters in JSON-LD', () => {
		expect(serializeJsonLd({ name: '</script><script>x' })).not.toContain('</script>');
		expect(serializeJsonLd({ name: '</script>' })).toContain('\\u003c/script>');
		const tag = jsonLdScriptTag({ '@context': 'https://schema.org', name: '</script>' });
		expect(tag.startsWith('<script type="application/ld+json">')).toBe(true);
		expect(tag.endsWith('</script>')).toBe(true);
		expect(tag).not.toContain('{@html');
		expect(tag.split('</script>')).toHaveLength(2);
	});
});

describe('noindex metadata on private/auth/claim pages', () => {
	it('marks login, customize and claim pages noindex', async () => {
		const db = await getDb();
		const login = await loginLoad(event('/login') as any);
		expect((login as any).seo.noindex).toBe(true);
		expect((login as any).seo.title).toContain('Log in');

		const user = (await db.prepare("SELECT id FROM users WHERE kind = 'human' LIMIT 1").get()) as {
			id: string;
		};
		const customize = await customizeLoad({
			...event('/customize'),
			locals: { user: { id: user.id, kind: 'human' } }
		} as any);
		expect((customize as any).seo.noindex).toBe(true);
		expect((customize as any).seo.title).toContain('Customize');

		await expect(
			claimLoad({
				...event('/claim/not-a-real-token'),
				params: { token: 'not-a-real-token' }
			} as any)
		).rejects.toMatchObject({ status: 404 });
	});
});
