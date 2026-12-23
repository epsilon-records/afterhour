import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateKeyPairSync, sign } from 'node:crypto';
import { closeDb, getDb } from '../src/lib/server/db';
import { seedDemo } from '../src/lib/server/seed';
import { clearOidcCache, OIDC_NEXT_COOKIE, safeNext } from '../src/lib/server/auth';
import { GET as startLogin } from '../src/routes/auth/login/+server';
import { GET as finishLogin } from '../src/routes/auth/callback/+server';
import { actions, load as loginPage } from '../src/routes/login/+page.server';

const ORIGIN = 'https://afterhour.party';
const ISSUER = 'https://clerk.test';

const OFF_SITE = [
	'/\\evil.example',
	'\\\\evil.example',
	'/\\/evil.example',
	'//evil.example',
	'///evil.example',
	'/\t/evil.example',
	'/\n/evil.example',
	'/\r\n/evil.example',
	'\t//evil.example',
	' //evil.example',
	'/\u0000/evil.example',
	'/\u0085/evil.example',
	'/.//evil.example',
	'/x/..//evil.example',
	'/%2e//evil.example',
	'/%2F/evil.example',
	'/%2Fevil.example',
	'/%5Cevil.example',
	'/%09/evil.example',
	'/%0A/evil.example',
	'/%252Fevil.example',
	'/%25255Cevil.example',
	'https://evil.example/',
	'http://afterhour.party/',
	'https://afterhour.party.evil.example/',
	'https://afterhour.party@evil.example/',
	'https:\\\\evil.example',
	'javascript:alert(1)',
	'data:text/html,x',
	'blob:https://afterhour.party/x',
	'/%',
	'/' + 'a'.repeat(3000),
	''
];
const ON_SITE: [string, string][] = [
	['/', '/'],
	['/discover?sort=charts&tag=a%5Cb#top', '/discover?sort=charts&tag=a%5Cb#top'],
	['/@nora', '/@nora'],
	['/playlists/pl_1?next=//evil.example', '/playlists/pl_1?next=//evil.example'],
	['/a/../friends', '/friends'],
	// Browsers read a same-scheme URL without slashes as a relative path.
	['https:evil.example', '/evil.example'],
	['https://afterhour.party/friends?x=1#y', '/friends?x=1#y']
];

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
let nonce = '';

function idToken(): string {
	const now = Math.floor(Date.now() / 1000);
	const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
	const data = `${encode({ alg: 'RS256', kid: 'k' })}.${encode({
		iss: ISSUER,
		aud: 'client',
		sub: 'clerk_redirect',
		email: 'redirect@example.com',
		email_verified: true,
		nonce,
		iat: now,
		exp: now + 600
	})}`;
	return `${data}.${sign('RSA-SHA256', Buffer.from(data), privateKey).toString('base64url')}`;
}

function cookieJar() {
	const jar = new Map<string, string>();
	return {
		get: (name: string) => jar.get(name),
		set: (name: string, value: string) => void jar.set(name, value),
		delete: (name: string) => void jar.delete(name)
	};
}

async function redirectOf(run: () => unknown): Promise<string> {
	try {
		await run();
	} catch (err) {
		const { location } = err as { location?: string };
		if (location) return location;
		throw err;
	}
	throw new Error('Expected a redirect');
}

async function begin(next: string) {
	const cookies = cookieJar();
	const url = new URL(`${ORIGIN}/auth/login`);
	url.searchParams.set('next', next);
	const authorize = new URL(await redirectOf(() => startLogin({ cookies, url } as any)));
	nonce = authorize.searchParams.get('nonce')!;
	const callback = new URL(
		`${ORIGIN}/auth/callback?code=c&state=${authorize.searchParams.get('state')}`
	);
	return {
		cookies,
		finish: () => redirectOf(() => finishLogin({ cookies, url: callback } as any))
	};
}

beforeAll(async () => {
	process.env.DATABASE_URL = 'memory://afterhour-redirects-test';
	Object.assign(process.env, {
		AFTERHOUR_OIDC_ISSUER: ISSUER,
		AFTERHOUR_OIDC_CLIENT_ID: 'client',
		AFTERHOUR_OIDC_CLIENT_SECRET: 'secret',
		AFTERHOUR_OIDC_AUTHORIZATION_ENDPOINT: `${ISSUER}/authorize`,
		AFTERHOUR_OIDC_TOKEN_ENDPOINT: `${ISSUER}/token`,
		AFTERHOUR_OIDC_JWKS_URI: `${ISSUER}/jwks`
	});
	await seedDemo(await getDb());
});
beforeEach(() => {
	clearOidcCache();
	vi.stubGlobal('fetch', async (input: string) =>
		input.endsWith('/jwks')
			? Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k' }] })
			: Response.json({ id_token: idToken() })
	);
});
afterAll(async () => {
	vi.unstubAllGlobals();
	for (const name of Object.keys(process.env)) {
		if (name.startsWith('AFTERHOUR_OIDC_') || name === 'AFTERHOUR_ALLOW_MOCK_AUTH') {
			delete process.env[name];
		}
	}
	await closeDb();
});

describe('post-login redirects stay on this site', () => {
	it('sends every off-site form home and never yields another host', () => {
		for (const value of OFF_SITE) {
			const next = safeNext(value, ORIGIN);
			expect(new URL(next, `${ORIGIN}/auth/callback`).origin, JSON.stringify(value)).toBe(ORIGIN);
			expect(next, JSON.stringify(value)).toBe('/');
		}
		expect(safeNext(null, ORIGIN)).toBe('/');
	});

	it('keeps path, query and fragment of local destinations', () => {
		for (const [value, expected] of ON_SITE) expect(safeNext(value, ORIGIN)).toBe(expected);
	});

	it('checks the destination when OIDC login stores it', async () => {
		expect((await begin('/\\evil.example')).cookies.get(OIDC_NEXT_COOKIE)).toBe('/');
		expect((await begin('/discover?tag=x')).cookies.get(OIDC_NEXT_COOKIE)).toBe('/discover?tag=x');
	});

	it('checks the stored destination again when OIDC login completes', async () => {
		for (const planted of ['/\\evil.example', '/\t/evil.example', 'https://evil.example/']) {
			const login = await begin('/discover');
			login.cookies.set(OIDC_NEXT_COOKIE, planted);
			expect(await login.finish(), JSON.stringify(planted)).toBe('/');
		}
		expect(await (await begin('/discover')).finish()).toBe('/discover');
	});

	it('checks the destination in the login page and the mock login', async () => {
		process.env.AFTERHOUR_ALLOW_MOCK_AUTH = 'true';
		for (const [value, expected] of [
			['/\\evil.example', '/'],
			['/\n/evil.example', '/'],
			['/friends?a=1', '/friends?a=1']
		]) {
			const url = new URL(`${ORIGIN}/login`);
			url.searchParams.set('next', value);
			expect(((await loginPage({ url } as any)) as any).next).toBe(expected);
			const body = new FormData();
			body.set('handle', 'nora');
			body.set('next', value);
			const request = new Request(`${ORIGIN}/login?/mockLogin`, { method: 'POST', body });
			expect(
				await redirectOf(() => actions.mockLogin({ request, cookies: cookieJar() } as any))
			).toBe(expected);
		}
	});
});
