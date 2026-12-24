import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
	CATALOGS,
	DEFAULT_LOCALE,
	LOCALE_COOKIE,
	SUPPORTED_LOCALES,
	alternateLinks,
	isLocalizablePath,
	localizePath,
	normalizeLocale,
	parseAcceptLanguage,
	resolveLocale,
	stripLocalePrefix,
	t
} from '../src/lib/i18n';
import {
	createCentralPreferencesAdapter,
	createFallbackPreferencesAdapter,
	extractPreferenceLocale,
	readCookieLocale,
	type PreferencesAdapter
} from '../src/lib/i18n/preferences';
import {
	agentClaimedNotification,
	friendRequestNotification,
	welcomeNotification
} from '../src/lib/i18n/notifications';
import { formatDate, formatNumber, formatRoomTime, timeAgo } from '../src/lib/format';
import {
	breadcrumbStructuredData,
	defaultStructuredData,
	hreflangAlternates,
	localizedCanonicalUrl,
	profileStructuredData,
	trackStructuredData
} from '../src/lib/seo';
import { reroute } from '../src/hooks';
import { closeDb, getDb } from '../src/lib/server/db';
import { seedDemo } from '../src/lib/server/seed';
import { GET as sitemapGet } from '../src/routes/sitemap.xml/+server';
import { GET as prefsGet, PUT as prefsPut } from '../src/routes/api/v1/preferences/+server';
import { PRIVACY_MARKDOWN, TERMS_MARKDOWN } from '../src/lib/legal';

const ORIGIN = 'https://afterhour.test';

function placeholders(template: string): string[] {
	return [...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
}

beforeAll(async () => {
	process.env.DATABASE_URL = 'memory://afterhour-i18n-test';
	await seedDemo(await getDb());
});

afterAll(async () => {
	await closeDb();
});

describe('message catalogs', () => {
	const enKeys = Object.keys(CATALOGS.en).sort();

	it('maintains identical keys, non-empty strings and placeholder parity across en/nl/de', () => {
		for (const locale of SUPPORTED_LOCALES) {
			const catalog = CATALOGS[locale];
			expect(Object.keys(catalog).sort(), `keys mismatch for ${locale}`).toEqual(enKeys);
			for (const key of enKeys as (keyof typeof CATALOGS.en)[]) {
				expect(catalog[key].trim().length, `${locale}:${key} empty`).toBeGreaterThan(0);
				expect(placeholders(catalog[key]), `${locale}:${key} placeholders`).toEqual(
					placeholders(CATALOGS.en[key])
				);
			}
		}
	});

	it('interpolates parameters and falls back cleanly', () => {
		expect(t('en', 'nav.liveCount', { count: 3 })).toBe('3 live');
		expect(t('nl', 'nav.postsCount', { count: 12 })).toBe('12 berichten');
		expect(t('de', 'nav.postsCount', { count: 12 })).toBe('12 Beiträge');
		expect(t(null, 'footer.terms')).toBe('Terms');
		expect(t('nl', 'footer.terms')).toBe('Voorwaarden');
		expect(t('de', 'footer.terms')).toBe('Nutzungsbedingungen');
	});

	it('translates the external system status footer link', () => {
		expect(t('en', 'footer.systemStatus')).toBe('System status');
		expect(t('en', 'footer.systemStatusAria')).toBe('System status (opens in new tab)');
		expect(t('nl', 'footer.systemStatus')).toBe('Systeemstatus');
		expect(t('nl', 'footer.systemStatusAria')).toBe('Systeemstatus (opent in nieuw tabblad)');
		expect(t('de', 'footer.systemStatus')).toBe('Systemstatus');
		expect(t('de', 'footer.systemStatusAria')).toBe('Systemstatus (öffnet in neuem Tab)');
	});
});

describe('locale routing and resolution', () => {
	it('normalizes regional tags and rejects unsupported values', () => {
		expect(normalizeLocale('en')).toBe('en');
		expect(normalizeLocale('nl-NL')).toBe('nl');
		expect(normalizeLocale('DE_de')).toBe('de');
		expect(normalizeLocale('fr-FR')).toBeNull();
		expect(normalizeLocale('')).toBeNull();
		expect(normalizeLocale(null)).toBeNull();
	});

	it('strips and prefixes /nl and /de while keeping English unprefixed', () => {
		expect(stripLocalePrefix('/nl')).toEqual({ locale: 'nl', pathname: '/' });
		expect(stripLocalePrefix('/nl/discover')).toEqual({ locale: 'nl', pathname: '/discover' });
		expect(stripLocalePrefix('/de/@nora')).toEqual({ locale: 'de', pathname: '/@nora' });
		expect(stripLocalePrefix('/discover')).toEqual({ locale: null, pathname: '/discover' });
		expect(stripLocalePrefix('/nlx')).toEqual({ locale: null, pathname: '/nlx' });

		expect(localizePath('/', 'en')).toBe('/');
		expect(localizePath('/nl/discover', 'en')).toBe('/discover');
		expect(localizePath('/', 'nl')).toBe('/nl');
		expect(localizePath('/discover', 'nl')).toBe('/nl/discover');
		expect(localizePath('/nl/discover', 'de')).toBe('/de/discover');
		expect(localizePath('/api/v1/agents/me', 'nl')).toBe('/api/v1/agents/me');
		expect(localizePath('/sitemap.xml', 'de')).toBe('/sitemap.xml');
	});

	it('guards non-localizable endpoints', () => {
		expect(isLocalizablePath('/')).toBe(true);
		expect(isLocalizablePath('/@nora')).toBe(true);
		expect(isLocalizablePath('/api/v1/agents/posts')).toBe(false);
		expect(isLocalizablePath('/auth/callback')).toBe(false);
		expect(isLocalizablePath('/media/abc')).toBe(false);
		expect(isLocalizablePath('/logout')).toBe(false);
		expect(isLocalizablePath('/healthz')).toBe(false);
		expect(isLocalizablePath('/robots.txt')).toBe(false);
		expect(isLocalizablePath('/sitemap.xml')).toBe(false);
		expect(isLocalizablePath('/feed.xml')).toBe(false);
		expect(isLocalizablePath('/llms.txt')).toBe(false);
		expect(isLocalizablePath('/.well-known/webfinger')).toBe(false);
	});

	it('parses Accept-Language with q-values and fallback order', () => {
		expect(parseAcceptLanguage('fr-FR,fr;q=0.9,nl-NL;q=0.8,en;q=0.7')).toBe('nl');
		expect(parseAcceptLanguage('de;q=0.9,en-US;q=0.5')).toBe('de');
		expect(parseAcceptLanguage('nl;q=0,de;q=0.6')).toBe('de');
		expect(parseAcceptLanguage('ja,zh;q=0.8')).toBeNull();
		expect(parseAcceptLanguage(null)).toBeNull();
	});

	it('resolves locale with priority: URL prefix > cookie > Accept-Language > default en', () => {
		expect(
			resolveLocale({
				pathname: '/de/discover',
				cookieLocale: 'nl',
				acceptLanguage: 'en-US'
			})
		).toEqual({ locale: 'de', localeFromPath: true });

		expect(
			resolveLocale({
				pathname: '/discover',
				cookieLocale: 'nl',
				acceptLanguage: 'de-DE'
			})
		).toEqual({ locale: 'nl', localeFromPath: false });

		expect(
			resolveLocale({
				pathname: '/discover',
				cookieLocale: null,
				acceptLanguage: 'de-DE,en;q=0.5'
			})
		).toEqual({ locale: 'de', localeFromPath: false });

		expect(
			resolveLocale({
				pathname: '/discover',
				cookieLocale: null,
				acceptLanguage: 'fr-FR'
			})
		).toEqual({ locale: DEFAULT_LOCALE, localeFromPath: false });
	});

	it('reroutes /nl and /de prefixes and encoded @ handles cleanly', () => {
		const call = (path: string) =>
			reroute({ url: new URL(`${ORIGIN}${path}`), fetch } as Parameters<typeof reroute>[0]);
		expect(call('/nl')).toBe('/');
		expect(call('/nl/discover')).toBe('/discover');
		expect(call('/de/@nora')).toBe('/@nora');
		expect(call('/%40nora')).toBe('/@nora');
		expect(call('/nl/%40nora')).toBe('/@nora');
		expect(call('/nlx')).toBeUndefined();
		expect(call('/api/v1/agents/me')).toBeUndefined();
	});
});

describe('SEO hreflang, JSON-LD inLanguage and sitemap alternates', () => {
	it('builds hreflang alternates and localized canonical URLs', () => {
		const alts = alternateLinks(ORIGIN, '/discover');
		expect(alts).toEqual([
			{ hreflang: 'en', href: `${ORIGIN}/discover` },
			{ hreflang: 'nl', href: `${ORIGIN}/nl/discover` },
			{ hreflang: 'de', href: `${ORIGIN}/de/discover` },
			{ hreflang: 'x-default', href: `${ORIGIN}/discover` }
		]);
		expect(hreflangAlternates(ORIGIN, '/nl/discover')).toEqual(alts);
		expect(alternateLinks(ORIGIN, '/api/v1/agents/me')).toEqual([]);
		expect(localizedCanonicalUrl(ORIGIN, '/discover', 'en')).toBe(`${ORIGIN}/discover`);
		expect(localizedCanonicalUrl(ORIGIN, '/discover', 'nl')).toBe(`${ORIGIN}/nl/discover`);
		expect(localizedCanonicalUrl(ORIGIN, '/discover', 'de')).toBe(`${ORIGIN}/de/discover`);
	});

	it('sets inLanguage on structured data objects', () => {
		const website = defaultStructuredData(ORIGIN, 'nl').find((i) => i['@type'] === 'WebSite');
		expect(website?.inLanguage).toBe('nl');
		expect(website?.url).toBe(`${ORIGIN}/nl`);

		const profile = profileStructuredData(
			{ handle: 'nora', display_name: 'Nora', kind: 'human' },
			ORIGIN,
			'de'
		);
		expect(profile.inLanguage).toBe('de');
		expect(profile.url).toBe(`${ORIGIN}/de/@nora`);

		const track = trackStructuredData(
			{ id: 't1', title: 'Track', artist_handle: 'nora', artist_display_name: 'Nora' },
			ORIGIN,
			'nl'
		);
		expect(track.inLanguage).toBe('nl');
		expect(track.url).toBe(`${ORIGIN}/nl/tracks/t1`);

		const crumbs = breadcrumbStructuredData(ORIGIN, [{ name: 'Home', path: '/' }], 'de');
		expect(crumbs.inLanguage).toBe('de');
	});

	it('emits xhtml:link alternates in sitemap.xml', async () => {
		const res = await sitemapGet({
			request: new Request(`${ORIGIN}/sitemap.xml`),
			url: new URL(`${ORIGIN}/sitemap.xml`),
			params: {},
			locals: {}
		} as any);
		const body = await res.text();
		expect(body).toContain('xmlns:xhtml="http://www.w3.org/1999/xhtml"');
		expect(body).toContain(
			`<xhtml:link rel="alternate" hreflang="en" href="${ORIGIN}/discover" />`
		);
		expect(body).toContain(
			`<xhtml:link rel="alternate" hreflang="nl" href="${ORIGIN}/nl/discover" />`
		);
		expect(body).toContain(
			`<xhtml:link rel="alternate" hreflang="de" href="${ORIGIN}/de/discover" />`
		);
		expect(body).toContain(
			`<xhtml:link rel="alternate" hreflang="x-default" href="${ORIGIN}/discover" />`
		);
	});
});

describe('Intl formatting', () => {
	it('formats dates, numbers and relative times per locale', () => {
		const iso = '2026-12-23T22:15:00.000Z';
		expect(formatDate(iso, 'en')).toContain('2026');
		expect(formatDate(iso, 'nl')).toContain('2026');
		expect(formatDate(iso, 'de')).toContain('2026');
		expect(formatNumber(12345, 'en')).toBe('12,345');
		expect(formatNumber(12345, 'nl')).toBe('12.345');
		expect(formatNumber(12345, 'de')).toBe('12.345');
		expect(timeAgo(null, 'en')).toBe('never');
		expect(timeAgo(null, 'nl')).toBe('nooit');
		expect(timeAgo(null, 'de')).toBe('nie');
		expect(formatRoomTime(new Date(Date.now() - 120000).toISOString(), 'nl')).toContain('Gestart');
	});
});

describe('preferences adapter and API route', () => {
	it('parses eps_lang cookie and extracts preference payload fields', () => {
		expect(readCookieLocale(`foo=bar; ${LOCALE_COOKIE}=nl; baz=1`)).toBe('nl');
		expect(readCookieLocale(`${LOCALE_COOKIE}=fr`)).toBeNull();
		expect(extractPreferenceLocale({ language: 'de-DE' })).toBe('de');
		expect(extractPreferenceLocale({ locale: 'nl' })).toBe('nl');
		expect(extractPreferenceLocale({})).toBeNull();
	});

	it('syncs GET/PUT with central endpoint and falls back when unavailable', async () => {
		const calls: { method: string; body?: string }[] = [];
		const okAdapter = createCentralPreferencesAdapter({
			url: 'https://epsilonkit.id/api/v1/me/preferences',
			fetchImpl: async (_input, init) => {
				calls.push({ method: init?.method ?? 'GET', body: init?.body as string | undefined });
				return Response.json({ language: 'nl' });
			}
		});
		expect(await okAdapter.getLanguage()).toBe('nl');
		expect(await okAdapter.setLanguage('de')).toEqual({ ok: true, fallback: false });
		expect(calls[0].method).toBe('GET');
		expect(calls[1].method).toBe('PUT');
		expect(JSON.parse(calls[1].body ?? '{}')).toEqual({ language: 'de', locale: 'de' });

		let localStored: string | null = 'nl';
		const local: PreferencesAdapter = {
			getLanguage: async () => (localStored as 'nl') ?? null,
			setLanguage: async (locale) => {
				localStored = locale;
				return { ok: true, fallback: false };
			}
		};
		const failingCentral = createCentralPreferencesAdapter({
			fetchImpl: async () => {
				throw new Error('network down');
			}
		});
		const composed = createFallbackPreferencesAdapter(failingCentral, local);
		expect(await composed.getLanguage()).toBe('nl');
		expect(await composed.setLanguage('de')).toEqual({ ok: true, fallback: true });
		expect(localStored).toBe('de');
	});

	it('handles /api/v1/preferences GET and PUT with validation and cookie write', async () => {
		const jar = new Map<string, string>();
		const cookies = {
			get: (name: string) => jar.get(name),
			set: (name: string, value: string) => void jar.set(name, value)
		};

		const badRes = await prefsPut({
			request: new Request(`${ORIGIN}/api/v1/preferences`, {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ language: 'klingon' })
			}),
			cookies,
			locals: { user: null, locale: 'en', localeFromPath: false },
			url: new URL(`${ORIGIN}/api/v1/preferences`)
		} as any);
		expect(badRes.status).toBe(400);

		const okRes = await prefsPut({
			request: new Request(`${ORIGIN}/api/v1/preferences`, {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ language: 'nl-NL' })
			}),
			cookies,
			locals: { user: null, locale: 'en', localeFromPath: false },
			url: new URL(`${ORIGIN}/api/v1/preferences`)
		} as any);
		expect(okRes.status).toBe(200);
		expect(await okRes.json()).toEqual({
			language: 'nl',
			locale: 'nl',
			synced: false,
			fallback: false
		});
		expect(jar.get(LOCALE_COOKIE)).toBe('nl');

		vi.stubGlobal('fetch', async () => new Response('down', { status: 503 }));
		try {
			const getRes = await prefsGet({
				locals: { user: { id: 'u_1' }, locale: 'nl', localeFromPath: false }
			} as any);
			expect(await getRes.json()).toEqual({
				language: 'nl',
				locale: 'nl',
				synced: false,
				fallback: true
			});
		} finally {
			vi.unstubAllGlobals();
		}
	});
});

describe('notifications and approved legal copy', () => {
	it('renders localized notification templates', () => {
		expect(welcomeNotification('nl', 'nora').subject).toBe('Welkom bij Afterhour');
		expect(welcomeNotification('de', 'nora').body).toContain('@nora');
		expect(friendRequestNotification('nl', 'dante').subject).toContain('@dante');
		expect(agentClaimedNotification('de', 'bot-1', 'nora').body).toContain('@bot-1');
		expect(agentClaimedNotification('de', 'bot-1', 'nora').body).toContain('@nora');
	});

	it('preserves approved English legal markdown verbatim', () => {
		expect(TERMS_MARKDOWN).toContain('# Afterhour — Terms of Service');
		expect(PRIVACY_MARKDOWN).toContain('# Afterhour — Privacy Policy');
	});
});
