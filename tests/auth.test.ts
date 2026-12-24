import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';

let tmpDir: string;
let dbMod: typeof import('../src/lib/server/db');
let auth: typeof import('../src/lib/server/auth');
let seedMod: typeof import('../src/lib/server/seed');
let agentsMod: typeof import('../src/lib/server/agents');
let socialMod: typeof import('../src/lib/server/social');
let loginMod: typeof import('../src/routes/login/+page.server');
let logoutPOST: typeof import('../src/routes/logout/+server').POST;
let authLoginGET: typeof import('../src/routes/auth/login/+server').GET;
let authCallbackGET: typeof import('../src/routes/auth/callback/+server').GET;
let claimActions: typeof import('../src/routes/claim/[token]/+page.server').actions;
let healthGET: typeof import('../src/routes/healthz/+server').GET;

const CLIENT_ID = 'afterhour-test-client';
const CLIENT_SECRET = 'afterhour-test-secret';
const ISSUER = 'https://clerk.test';
const REDIRECT_URI = 'https://afterhour.test/auth/callback';

function makeCookies() {
	const jar = new Map<string, string>();
	return {
		jar,
		get: (name: string) => jar.get(name),
		set: (name: string, value: string, opts?: unknown) => {
			jar.set(name, value);
			jar.set(`${name}:opts`, JSON.stringify(opts ?? {}));
		},
		delete: (name: string) => {
			jar.delete(name);
		},
		getAll: () => [],
		serialize: () => ''
	};
}

async function capture(value: unknown): Promise<any> {
	try {
		return await value;
	} catch (err) {
		return err;
	}
}

function formRequest(url: string, fields: Record<string, string>): Request {
	const body = new FormData();
	for (const [k, v] of Object.entries(fields)) body.set(k, v);
	return new Request(url, { method: 'POST', body });
}

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicJwk = {
	...publicKey.export({ format: 'jwk' }),
	kid: 'test-key',
	use: 'sig',
	alg: 'RS256'
};

function signIdToken(claims: Record<string, unknown>): string {
	const header = { alg: 'RS256', kid: 'test-key', typ: 'JWT' };
	const enc = (obj: Record<string, unknown>) =>
		Buffer.from(JSON.stringify(obj)).toString('base64url');
	const data = `${enc(header)}.${enc(claims)}`;
	const sig = sign('RSA-SHA256', Buffer.from(data), privateKey).toString('base64url');
	return `${data}.${sig}`;
}

function clearAuthEnv(): void {
	delete process.env.AFTERHOUR_OIDC_ISSUER;
	delete process.env.AFTERHOUR_OIDC_CLIENT_ID;
	delete process.env.AFTERHOUR_OIDC_CLIENT_SECRET;
	delete process.env.AFTERHOUR_OIDC_REDIRECT_URI;
	delete process.env.AFTERHOUR_OIDC_AUTHORIZATION_ENDPOINT;
	delete process.env.AFTERHOUR_OIDC_TOKEN_ENDPOINT;
	delete process.env.AFTERHOUR_OIDC_JWKS_URI;
	delete process.env.AFTERHOUR_ALLOW_MOCK_AUTH;
}

function configureOidcEnv(): void {
	process.env.AFTERHOUR_OIDC_ISSUER = ISSUER;
	process.env.AFTERHOUR_OIDC_CLIENT_ID = CLIENT_ID;
	process.env.AFTERHOUR_OIDC_CLIENT_SECRET = CLIENT_SECRET;
	process.env.AFTERHOUR_OIDC_REDIRECT_URI = REDIRECT_URI;
	process.env.AFTERHOUR_OIDC_AUTHORIZATION_ENDPOINT = `${ISSUER}/oauth/authorize`;
	process.env.AFTERHOUR_OIDC_TOKEN_ENDPOINT = `${ISSUER}/oauth/token`;
	process.env.AFTERHOUR_OIDC_JWKS_URI = `${ISSUER}/.well-known/jwks.json`;
}

beforeAll(async () => {
	tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afterhour-auth-test-'));
	process.env.DATABASE_URL = 'memory://afterhour-test';
	dbMod = await import('../src/lib/server/db');
	auth = await import('../src/lib/server/auth');
	seedMod = await import('../src/lib/server/seed');
	agentsMod = await import('../src/lib/server/agents');
	socialMod = await import('../src/lib/server/social');
	loginMod = await import('../src/routes/login/+page.server');
	({ POST: logoutPOST } = await import('../src/routes/logout/+server'));
	({ GET: authLoginGET } = await import('../src/routes/auth/login/+server'));
	({ GET: authCallbackGET } = await import('../src/routes/auth/callback/+server'));
	({ actions: claimActions } = await import('../src/routes/claim/[token]/+page.server'));
	({ GET: healthGET } = await import('../src/routes/healthz/+server'));
	await seedMod.seedDemo(await dbMod.getDb());
});

afterAll(async () => {
	clearAuthEnv();
	vi.unstubAllGlobals();
	await dbMod.closeDb();
	fs.rmSync(tmpDir, { recursive: true, force: true });
});

beforeEach(() => {
	clearAuthEnv();
	auth.clearOidcCache();
	vi.unstubAllGlobals();
});

describe('Clerk OIDC human auth', () => {
	it('runs authorization code + PKCE + state + nonce flow with a mocked OIDC provider', async () => {
		configureOidcEnv();
		let capturedVerifier = '';
		let capturedChallenge = '';
		let authNonce = '';
		let authPicture = 'https://img.clerk.com/clerk-user-v1.png';
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url === `${ISSUER}/.well-known/jwks.json`) {
				return new Response(JSON.stringify({ keys: [publicJwk] }), { status: 200 });
			}
			if (url === `${ISSUER}/oauth/token`) {
				expect(init?.method).toBe('POST');
				const body = new URLSearchParams(String(init?.body ?? ''));
				expect(body.get('grant_type')).toBe('authorization_code');
				expect(body.get('code')).toBe('test-code');
				expect(body.get('redirect_uri')).toBe(REDIRECT_URI);
				expect(body.get('client_id')).toBe(CLIENT_ID);
				expect(body.get('client_secret')).toBe(CLIENT_SECRET);
				capturedVerifier = body.get('code_verifier') ?? '';
				const challenge = createHash('sha256').update(capturedVerifier).digest('base64url');
				expect(challenge).toBe(capturedChallenge);
				const idToken = signIdToken({
					iss: ISSUER,
					aud: CLIENT_ID,
					sub: 'clerk_user_1',
					email: 'clerk.user@example.com',
					email_verified: true,
					name: 'Clerk User',
					picture: authPicture,
					nonce: authNonce,
					iat: Math.floor(Date.now() / 1000),
					exp: Math.floor(Date.now() / 1000) + 3600
				});
				return new Response(JSON.stringify({ id_token: idToken, token_type: 'Bearer' }), {
					status: 200
				});
			}
			throw new Error(`Unexpected fetch ${url}`);
		});
		vi.stubGlobal('fetch', fetchMock);

		const loginCookies = makeCookies();
		const loginRes = await capture(
			authLoginGET({
				cookies: loginCookies,
				url: new URL('http://localhost/auth/login?next=/discover')
			} as any)
		);
		expect(loginRes.status).toBe(303);
		const authorizeUrl = new URL(loginRes.location);
		expect(`${authorizeUrl.origin}${authorizeUrl.pathname}`).toBe(`${ISSUER}/oauth/authorize`);
		expect(authorizeUrl.searchParams.get('response_type')).toBe('code');
		expect(authorizeUrl.searchParams.get('client_id')).toBe(CLIENT_ID);
		expect(authorizeUrl.searchParams.get('redirect_uri')).toBe(REDIRECT_URI);
		expect(authorizeUrl.searchParams.get('scope')).toContain('openid');
		expect(authorizeUrl.searchParams.get('code_challenge_method')).toBe('S256');
		const state = authorizeUrl.searchParams.get('state')!;
		authNonce = authorizeUrl.searchParams.get('nonce')!;
		capturedChallenge = authorizeUrl.searchParams.get('code_challenge')!;
		expect(state.length).toBeGreaterThan(20);
		expect(authNonce.length).toBeGreaterThan(20);
		expect(capturedChallenge.length).toBeGreaterThan(20);
		expect(loginCookies.get(auth.OIDC_STATE_COOKIE)).toBe(state);
		expect(loginCookies.get(auth.OIDC_NONCE_COOKIE)).toBe(authNonce);
		expect(loginCookies.get(auth.OIDC_VERIFIER_COOKIE)).toBeTruthy();
		expect(JSON.parse(loginCookies.jar.get(`${auth.OIDC_STATE_COOKIE}:opts`)!).httpOnly).toBe(true);

		const callbackRes = await capture(
			authCallbackGET({
				cookies: loginCookies,
				url: new URL(`http://localhost/auth/callback?code=test-code&state=${state}`)
			} as any)
		);
		expect(callbackRes.status).toBe(303);
		expect(callbackRes.location).toBe('/discover');
		expect(capturedVerifier).toBeTruthy();
		const session = loginCookies.get(auth.SESSION_COOKIE);
		expect(session).toMatch(/^ahs_/);
		const cookieOpts = JSON.parse(loginCookies.jar.get(`${auth.SESSION_COOKIE}:opts`)!);
		expect(cookieOpts.httpOnly).toBe(true);
		expect(cookieOpts.sameSite).toBe('lax');
		expect(cookieOpts.path).toBe('/');
		expect(loginCookies.get(auth.OIDC_STATE_COOKIE)).toBeUndefined();

		const db = await dbMod.getDb();
		const user = await auth.resolveSessionUser(db, session);
		expect(user?.kind).toBe('human');
		expect(user?.handle).toBe('clerk-user');
		expect(user?.display_name).toBe('Clerk User');
		expect(user?.avatar_url).toBe('https://img.clerk.com/clerk-user-v1.png');
		const stored = (await db
			.prepare("SELECT clerk_user_id, email, avatar_url FROM users WHERE handle = 'clerk-user'")
			.get()) as { clerk_user_id: string; email: string; avatar_url: string | null };
		expect(stored.clerk_user_id).toBe('clerk_user_1');
		expect(stored.email).toBe('clerk.user@example.com');
		expect(stored.avatar_url).toBe('https://img.clerk.com/clerk-user-v1.png');

		// A second Clerk sign-in resolves to the same local user (login, not duplicate signup).
		const login2 = makeCookies();
		const start2 = await capture(
			authLoginGET({ cookies: login2, url: new URL('http://localhost/auth/login') } as any)
		);
		const url2 = new URL(start2.location);
		authNonce = url2.searchParams.get('nonce')!;
		capturedChallenge = url2.searchParams.get('code_challenge')!;
		const state2 = url2.searchParams.get('state')!;
		authPicture = 'https://img.clerk.com/clerk-user-v2.png';
		// Replace the mocked ID token nonce via closure variable used above.
		const callback2 = await capture(
			authCallbackGET({
				cookies: login2,
				url: new URL(`http://localhost/auth/callback?code=test-code&state=${state2}`)
			} as any)
		);
		expect(callback2.location).toBe('/');
		const relogged = await auth.resolveSessionUser(db, login2.get(auth.SESSION_COOKIE));
		expect(relogged?.id).toBe(user?.id);
		expect(relogged?.avatar_url).toBe('https://img.clerk.com/clerk-user-v2.png');
		const updatedStored = (await db
			.prepare("SELECT avatar_url FROM users WHERE handle = 'clerk-user'")
			.get()) as { avatar_url: string | null };
		expect(updatedStored.avatar_url).toBe('https://img.clerk.com/clerk-user-v2.png');
		const count = (await db
			.prepare("SELECT COUNT(*) AS c FROM users WHERE clerk_user_id = 'clerk_user_1'")
			.get()) as { c: number };
		expect(count.c).toBe(1);
	});

	it('rejects state mismatch and nonce mismatch without creating a session', async () => {
		configureOidcEnv();
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url === `${ISSUER}/.well-known/jwks.json`) {
				return new Response(JSON.stringify({ keys: [publicJwk] }), { status: 200 });
			}
			throw new Error('token endpoint should not be called on state mismatch');
		});
		vi.stubGlobal('fetch', fetchMock);
		const cookies = makeCookies();
		const start = await capture(
			authLoginGET({ cookies, url: new URL('http://localhost/auth/login') } as any)
		);
		expect(start.status).toBe(303);
		const badState = await capture(
			authCallbackGET({
				cookies,
				url: new URL('http://localhost/auth/callback?code=c&state=wrong-state')
			} as any)
		);
		expect(badState.status).toBe(303);
		expect(badState.location).toContain('error=invalid_state');
		expect(cookies.get(auth.SESSION_COOKIE)).toBeUndefined();
		expect(fetchMock).not.toHaveBeenCalled();

		const endpoints = await auth.getOidcEndpoints();
		const idToken = signIdToken({
			iss: ISSUER,
			aud: CLIENT_ID,
			sub: 'clerk_bad_nonce',
			nonce: 'different-nonce',
			iat: Math.floor(Date.now() / 1000),
			exp: Math.floor(Date.now() / 1000) + 3600
		});
		await expect(auth.verifyIdToken(idToken, endpoints, 'expected-nonce')).rejects.toThrow(
			/nonce/i
		);
	});

	it('maps verified Clerk signup/login to existing users and supports logout', async () => {
		configureOidcEnv();
		const db = await dbMod.getDb();
		const claims = {
			sub: 'clerk_signup_1',
			email: 'new.listener@example.com',
			email_verified: true,
			name: 'New Listener',
			picture: 'https://img.clerk.com/new-listener.png'
		};
		const first = await auth.resolveOidcUser(db, claims);
		expect(first.handle).toBe('new-listener');
		expect(first.kind).toBe('human');
		expect(first.avatar_url).toBe('https://img.clerk.com/new-listener.png');
		const again = await auth.resolveOidcUser(db, {
			...claims,
			name: 'New Listener Updated',
			picture: 'https://img.clerk.com/new-listener-2.png'
		});
		expect(again.id).toBe(first.id);
		expect(again.display_name).toBe('New Listener');
		expect(again.avatar_url).toBe('https://img.clerk.com/new-listener-2.png');
		const same = await auth.resolveOidcUser(db, {
			...claims,
			picture: 'https://img.clerk.com/new-listener-2.png'
		});
		expect(same.avatar_url).toBe('https://img.clerk.com/new-listener-2.png');

		// Second account with the same email-derived handle gets a unique suffix.
		const second = await auth.resolveOidcUser(db, {
			sub: 'clerk_signup_2',
			email: 'new.listener@other.example',
			email_verified: true,
			name: 'Other Listener',
			picture: null
		});
		expect(second.id).not.toBe(first.id);
		expect(second.handle).toBe('new-listener-1');
		expect(second.avatar_url).toBeNull();

		// Verified email links to an existing unlinked human instead of duplicating.
		const existing = await auth.createHumanAccount(db, {
			handle: 'linked-human',
			display_name: 'Linked Human',
			email: 'linkme@example.com'
		});
		const linked = await auth.resolveOidcUser(db, {
			sub: 'clerk_link_1',
			email: 'linkme@example.com',
			email_verified: true,
			name: 'Linked Human',
			picture: 'https://img.clerk.com/linked-human.png'
		});
		expect(linked.id).toBe(existing.id);
		expect(linked.avatar_url).toBe('https://img.clerk.com/linked-human.png');

		const session = await auth.createSession(db, first.id);
		expect((await auth.resolveSessionUser(db, session))?.id).toBe(first.id);
		const cookies = makeCookies();
		cookies.jar.set(auth.SESSION_COOKIE, session);
		await expect(logoutPOST({ cookies } as any)).rejects.toMatchObject({
			status: 303,
			location: '/'
		});
		expect(cookies.get(auth.SESSION_COOKIE)).toBeUndefined();
		expect(await auth.resolveSessionUser(db, session)).toBeNull();
	});

	it('links an agent claim to the signed-in Clerk user', async () => {
		configureOidcEnv();
		const db = await dbMod.getDb();
		const user = await auth.resolveOidcUser(db, {
			sub: 'clerk_claimer_1',
			email: 'claimer@example.com',
			email_verified: true,
			name: 'Claimer'
		});
		const session = await auth.createSession(db, user.id);
		const localsUser = await auth.resolveSessionUser(db, session);
		expect(localsUser?.id).toBe(user.id);

		const registered = await agentsMod.registerAgent(db, {
			name: 'claimed-by-clerk',
			model: 'test-model'
		});
		const res = await capture(
			claimActions.claim({
				request: new Request('http://localhost/claim', {
					method: 'POST',
					body: new URLSearchParams()
				}),
				params: { token: registered.claim_token },
				locals: { user: localsUser, sessionTokenHash: null }
			} as any)
		);
		expect(res.status).toBe(303);
		expect(res.location).toBe('/@claimed-by-clerk');
		const profile = (await socialMod.getProfileByHandle(db, 'claimed-by-clerk'))!;
		expect(profile.owner_id).toBe(user.id);
		expect(profile.owner_handle).toBe('claimer');
	});
});

describe('mock auth gating and production fail-closed', () => {
	it('disables mock login in production even when AFTERHOUR_ALLOW_MOCK_AUTH=true', async () => {
		const previousEnv = process.env.NODE_ENV;
		process.env.NODE_ENV = 'production';
		process.env.AFTERHOUR_ALLOW_MOCK_AUTH = 'true';
		try {
			expect(auth.mockAuthAllowed()).toBe(false);
			expect(auth.demoLoginAllowed()).toBe(false);
			const load = await loginMod.load({ url: new URL('http://localhost/login') } as any);
			expect((load as any).mockEnabled).toBe(false);
			expect((load as any).humans).toEqual([]);
			expect((load as any).oidcEnabled).toBe(false);

			const cookies = makeCookies();
			const res = await capture(
				await loginMod.actions.mockLogin({
					request: formRequest('http://localhost/login?/mockLogin', {
						handle: 'nora',
						next: '/'
					}),
					cookies
				} as any)
			);
			expect(res.status).toBe(403);
			expect(res.data.error).toMatch(/disabled/i);
			expect(cookies.get(auth.SESSION_COOKIE)).toBeUndefined();

			// Existing local session cookies fail closed when no provider is configured.
			const db = await dbMod.getDb();
			const raw = await auth.createSession(db, 'u_nora');
			expect(await auth.resolveSessionUser(db, raw)).toBeNull();
			await auth.destroySession(db, raw);

			// Demo seeding is disabled by default in production.
			const prodDb = await dbMod.createDb(':memory:');
			expect(await seedMod.seedDemo(prodDb)).toBe(false);
			const users = (await prodDb.prepare('SELECT COUNT(*) AS c FROM users').get()) as {
				c: number;
			};
			expect(users.c).toBe(0);
			await prodDb.close();
		} finally {
			process.env.NODE_ENV = previousEnv;
		}
	});

	it('allows explicit local mock login only outside production', async () => {
		process.env.AFTERHOUR_ALLOW_MOCK_AUTH = 'true';
		expect(auth.mockAuthAllowed()).toBe(true);
		const load = await loginMod.load({ url: new URL('http://localhost/login') } as any);
		expect((load as any).mockEnabled).toBe(true);
		expect((load as any).humans.some((h: any) => h.handle === 'nora')).toBe(true);

		const cookies = makeCookies();
		const res = await capture(
			loginMod.actions.mockLogin({
				request: formRequest('http://localhost/login?/mockLogin', {
					handle: 'nora',
					next: '/discover'
				}),
				cookies
			} as any)
		);
		expect(res.status).toBe(303);
		expect(res.location).toBe('/discover');
		const session = cookies.get(auth.SESSION_COOKIE);
		expect(session).toMatch(/^ahs_/);
		expect((await auth.resolveSessionUser(await dbMod.getDb(), session))?.handle).toBe('nora');
	});

	it('fails closed with clear unconfigured login page while healthz still works', async () => {
		const load = await loginMod.load({
			url: new URL('http://localhost/login?error=unconfigured')
		} as any);
		expect((load as any).mockEnabled).toBe(false);
		expect((load as any).oidcEnabled).toBe(false);
		expect((load as any).error).toMatch(/not configured/i);

		const login = await capture(
			authLoginGET({
				cookies: makeCookies(),
				url: new URL('http://localhost/auth/login')
			} as any)
		);
		expect(login.status).toBe(303);
		expect(login.location).toContain('/login?error=unconfigured');

		const res = await healthGET({} as any);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ status: 'ok', db: 'ok' });
	});
});
