import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeDb, getDb } from '../src/lib/server/db';
import { seedDemo } from '../src/lib/server/seed';
import { renderMarkdown, TERMS_MARKDOWN, PRIVACY_MARKDOWN } from '../src/lib/legal';
import { applySecurityHeaders, SECURITY_HEADERS } from '../src/lib/server/security';
import { GET as sitemapGet } from '../src/routes/sitemap.xml/+server';
import { load as termsLoad } from '../src/routes/terms/+page.server';
import { load as privacyLoad } from '../src/routes/privacy/+page.server';
import { load as contactLoad } from '../src/routes/contact/+page.server';
import { load as statusLoad } from '../src/routes/status/+page.server';

const ORIGIN = 'https://afterhour.test';

function event(path: string, init?: RequestInit): any {
	const url = `${ORIGIN}${path}`;
	return {
		request: new Request(url, init),
		url: new URL(url),
		params: {},
		locals: {},
		setHeaders: () => undefined
	};
}

beforeAll(async () => {
	process.env.DATABASE_URL = 'memory://afterhour-launch-test';
	await seedDemo(await getDb());
});

afterAll(async () => {
	await closeDb();
});

describe('legal markdown rendering', () => {
	it('renders headings, bold, lists, code and email links from the approved drafts', () => {
		const html = renderMarkdown(
			'# Title\n\n**Effective date:** 23 December 2026\n**Contact:** hello@example.com\n\nParagraph with `code` and **bold**.\n\n## Section\n\n- one\n- two'
		);
		expect(html).toContain('<h1>Title</h1>');
		expect(html).toContain('<strong>Effective date:</strong> 23 December 2026');
		expect(html).toContain('<a href="mailto:hello@example.com">hello@example.com</a>');
		expect(html).toContain('<code>code</code>');
		expect(html).toContain('<h2>Section</h2>');
		expect(html).toContain('<ul><li>one</li><li>two</li></ul>');
		expect(html).not.toContain('<script');
	});

	it('keeps the approved legal drafts intact and privacy free of Google Fonts', () => {
		expect(TERMS_MARKDOWN).toContain('# Afterhour — Terms of Service');
		expect(TERMS_MARKDOWN).toContain('**Effective date:** 23 December 2026');
		expect(PRIVACY_MARKDOWN).toContain('# Afterhour — Privacy Policy');
		expect(PRIVACY_MARKDOWN).toContain('hello@epsilonrecords.com');
		expect(PRIVACY_MARKDOWN.toLowerCase()).not.toContain('google fonts');
	});
});

describe('public launch pages', () => {
	it('serves indexable terms and privacy pages with legal content', async () => {
		const terms = (await termsLoad(event('/terms'))) as any;
		expect(terms.seo.noindex).toBe(false);
		expect(terms.seo.title).toContain('Terms of Service');
		expect(terms.html).toContain('<h1>Afterhour — Terms of Service</h1>');
		expect(terms.html).toContain('<h2>1. Who may use Afterhour</h2>');
		expect(terms.html).toContain('mailto:hello@epsilonrecords.com');

		const privacy = (await privacyLoad(event('/privacy'))) as any;
		expect(privacy.seo.noindex).toBe(false);
		expect(privacy.seo.title).toContain('Privacy Policy');
		expect(privacy.html).toContain('<h1>Afterhour — Privacy Policy</h1>');
		expect(privacy.html).toContain('<h2>5. Your rights</h2>');
		expect(privacy.html).toContain('Effective date');
	});

	it('serves contact details without secrets', async () => {
		const contact = (await contactLoad(event('/contact'))) as any;
		expect(contact.seo.title).toContain('Contact');
		expect(JSON.stringify(contact)).not.toMatch(/secret|password|api_key/i);
	});

	it('reports service and database health with last checked and no secrets', async () => {
		let cacheControl = '';
		const status = (await statusLoad({
			...event('/status'),
			setHeaders: (headers: Record<string, string>) => {
				cacheControl = headers['cache-control'];
			}
		} as any)) as any;
		expect(status.service).toBe('operational');
		expect(status.database).toBe('operational');
		expect(new Date(status.lastChecked).toString()).not.toBe('Invalid Date');
		expect(cacheControl).toBe('no-store');
		expect(JSON.stringify(status)).not.toMatch(/DATABASE_URL|password|secret|token/i);
	});

	it('includes terms, privacy, contact and status in the sitemap', async () => {
		const body = await (await sitemapGet(event('/sitemap.xml'))).text();
		for (const path of ['/terms', '/privacy', '/contact', '/status']) {
			expect(body).toContain(`<loc>${ORIGIN}${path}</loc>`);
		}
	});
});

describe('security headers', () => {
	it('sets baseline headers and strips x-powered-by', () => {
		const headers = new Headers({ 'x-powered-by': 'Express' });
		applySecurityHeaders(headers);
		expect(headers.get('x-content-type-options')).toBe(SECURITY_HEADERS['x-content-type-options']);
		expect(headers.get('x-frame-options')).toBe('DENY');
		expect(headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
		expect(headers.get('permissions-policy')).toContain('camera=()');
		expect(headers.has('x-powered-by')).toBe(false);
		expect(headers.get('content-security-policy')).toBeNull();
	});
});
