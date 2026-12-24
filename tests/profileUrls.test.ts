import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { reroute } from '../src/hooks';
import { closeDb, getDb } from '../src/lib/server/db';
import { seedDemo } from '../src/lib/server/seed';
import { load as profileLoad, actions } from '../src/routes/@[handle]/+page.server';
import { load as followersLoad } from '../src/routes/@[handle]/followers/+page.server';
import { load as followingLoad } from '../src/routes/@[handle]/following/+page.server';
import { GET as legacyGet, POST as legacyPost } from '../src/routes/u/[handle]/[...rest]/+server';
import { GET as sitemapGet } from '../src/routes/sitemap.xml/+server';
import { GET as feedGet } from '../src/routes/feed.xml/+server';
import { GET as llmsGet } from '../src/routes/llms.txt/+server';
import { GET as webfingerGet } from '../src/routes/.well-known/webfinger/+server';
import { GET as actorGet } from '../src/routes/api/v1/federation/profiles/[handle]/+server';

const ORIGIN = 'https://afterhour.example';

function event(path: string, params: Record<string, string> = {}): any {
	const url = `${ORIGIN}${path}`;
	return { request: new Request(url), url: new URL(url), params, locals: { user: null } };
}

function redirectOf(fn: () => unknown): { status: number; location: string } {
	try {
		fn();
	} catch (err) {
		return err as { status: number; location: string };
	}
	throw new Error('Expected a redirect');
}

let previousOrigin: string | undefined;

beforeAll(async () => {
	previousOrigin = process.env.ORIGIN;
	process.env.ORIGIN = ORIGIN;
	process.env.DATABASE_URL = 'memory://afterhour-profile-urls-test';
	process.env.AFTERHOUR_FEDERATION_ENABLED = 'true';
	await seedDemo(await getDb());
	await (await getDb()).exec("UPDATE users SET federation_opt_in = TRUE WHERE handle = 'nora'");
});

afterAll(async () => {
	delete process.env.AFTERHOUR_FEDERATION_ENABLED;
	if (previousOrigin === undefined) delete process.env.ORIGIN;
	else process.env.ORIGIN = previousOrigin;
	await closeDb();
});

describe('canonical /@handle profile URLs', () => {
	it('uses /@handle as canonical path and structured data URL', async () => {
		const page = (await profileLoad(event('/@nora', { handle: 'nora' }))) as any;
		expect(page.profile.handle).toBe('nora');
		expect(page.seo.canonicalPath).toBe('/@nora');
		expect(page.seo.jsonLd[0].url).toBe('https://afterhour.example/@nora');
		const followers = (await followersLoad(event('/@nora/followers', { handle: 'nora' }))) as any;
		expect(followers.seo.canonicalPath).toBe('/@nora/followers');
		const following = (await followingLoad(event('/@nora/following', { handle: 'nora' }))) as any;
		expect(following.seo.canonicalPath).toBe('/@nora/following');
	});

	it('accepts a percent-encoded @', () => {
		expect(reroute(event('/%40nora/followers'))).toBe('/@nora/followers');
		expect(reroute(event('/@nora'))).toBeUndefined();
		expect(reroute(event('/discover'))).toBeUndefined();
	});

	it('returns signed-out visitors to /@handle after login', async () => {
		await expect(
			actions.followAction(event('/@nora', { handle: 'nora' }) as any)
		).rejects.toMatchObject({ status: 303, location: '/login?next=/@nora' });
	});

	it('permanently redirects legacy /u/ URLs, keeping subpages and query', () => {
		const get = (path: string, handle: string, rest = '') =>
			redirectOf(() => legacyGet(event(path, { handle, rest })));
		expect(get('/u/nora', 'nora')).toMatchObject({ status: 308, location: '/@nora' });
		expect(get('/u/Nora?tab=a', 'Nora')).toMatchObject({ location: '/@nora?tab=a' });
		expect(get('/u/nora/followers', 'nora', 'followers')).toMatchObject({
			status: 308,
			location: '/@nora/followers'
		});
		expect(get('/u/%2Fevil.com', '/evil.com').location).toBe('/@%2Fevil.com');
		expect(
			redirectOf(() => legacyPost(event('/u/nora?/followAction', { handle: 'nora', rest: '' })))
		).toMatchObject({ status: 308, location: '/@nora?/followAction' });
	});

	it('never emits /u/ in sitemap, feed, llms.txt, WebFinger or actors', async () => {
		const bodies = await Promise.all(
			[
				sitemapGet(event('/sitemap.xml')),
				feedGet(event('/feed.xml')),
				llmsGet(event('/llms.txt')),
				webfingerGet(event('/.well-known/webfinger?resource=acct:nora@afterhour.example')),
				actorGet(event('/api/v1/federation/profiles/nora', { handle: 'nora' }))
			].map(async (res) => (await res).text())
		);
		for (const body of bodies) {
			expect(body).toContain(`${ORIGIN}/@`);
			expect(body).not.toContain('/u/');
		}
		expect(JSON.parse(bodies[4]).profileUrl).toBe('https://afterhour.example/@nora');
	});
});
