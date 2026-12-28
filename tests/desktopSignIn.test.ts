import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { render } from 'svelte/server';
import {
	createHumanAccount,
	createSession,
	hashToken,
	resolveSessionUser,
	SESSION_COOKIE
} from '../src/lib/server/auth';
import { closeDb, getDb, type Db } from '../src/lib/server/db';
import { issueDesktopCode, redeemDesktopCode } from '../src/lib/server/desktopSignIn';
import { RATE_LIMITS, resetRateLimits } from '../src/lib/server/rateLimit';
import { applySecurityHeaders } from '../src/lib/server/security';
import { CATALOGS, SUPPORTED_LOCALES } from '../src/lib/i18n';
import { load } from '../src/routes/auth/desktop/start/+page.server';
import Page from '../src/routes/auth/desktop/start/+page.svelte';
import { POST as confirmPOST } from '../src/routes/auth/desktop/confirm/+server';
import { POST as exchangePOST } from '../src/routes/api/v1/auth/desktop/exchange/+server';
import type { SessionUser } from '../src/lib/types';

const ORIGIN = 'https://afterhour.test';
const saved = { ...process.env };
let db: Db;
let user: SessionUser;
let count = 0;

/** What the Mac app makes before it opens the browser. */
function appRequest() {
	const verifier = randomBytes(32).toString('base64url');
	const challenge = createHash('sha256').update(verifier).digest('base64url');
	return { verifier, challenge, state: randomBytes(24).toString('base64url') };
}
type App = ReturnType<typeof appRequest>;

const query = (app: App) => ({
	code_challenge: app.challenge,
	code_challenge_method: 'S256',
	state: app.state
});

async function start(
	params: Record<string, string>,
	as: SessionUser | null = user
): Promise<{ data?: any; thrown?: any; headers: Record<string, string> }> {
	const url = new URL(`${ORIGIN}/auth/desktop/start?${new URLSearchParams(params)}`);
	const headers: Record<string, string> = {};
	const event = {
		url,
		locals: { user: as, locale: 'en' },
		setHeaders: (h: Record<string, string>) => Object.assign(headers, h),
		getClientAddress: () => '203.0.113.5'
	};
	try {
		return { data: await load(event as any), headers };
	} catch (thrown) {
		return { thrown, headers };
	}
}

const sameOrigin = { origin: ORIGIN, 'sec-fetch-site': 'same-origin' };

async function confirm(
	fields: Record<string, string>,
	{ as = user as SessionUser | null, headers = sameOrigin as Record<string, string> } = {}
): Promise<Response> {
	const url = `${ORIGIN}/auth/desktop/confirm`;
	return confirmPOST({
		url: new URL(url),
		request: new Request(url, { method: 'POST', headers, body: new URLSearchParams(fields) }),
		locals: { user: as, locale: 'en' }
	} as any);
}

async function exchange(
	body: Record<string, unknown>,
	{ headers = sameOrigin as Record<string, string>, cookie = undefined as string | undefined } = {}
) {
	const jar = new Map<string, string>(cookie ? [[SESSION_COOKIE, cookie]] : []);
	const set: Record<string, string> = {};
	const url = `${ORIGIN}/api/v1/auth/desktop/exchange`;
	const response = await exchangePOST({
		url: new URL(url),
		request: new Request(url, {
			method: 'POST',
			headers: { 'content-type': 'application/json', ...headers },
			body: JSON.stringify(body)
		}),
		cookies: { get: (n: string) => jar.get(n), set: (n: string, v: string) => jar.set(n, v) },
		setHeaders: (h: Record<string, string>) => Object.assign(set, h),
		getClientAddress: () => '203.0.113.5'
	} as any);
	return {
		status: response.status,
		text: await response.text(),
		session: jar.get(SESSION_COOKIE),
		headers: set
	};
}

/** Confirm as `user` and return the code the browser hands to the app. */
async function confirmedCode(app: App): Promise<string> {
	const response = await confirm({ ...query(app), account: user.id, decision: 'confirm' });
	return new URL(response.headers.get('location')!).searchParams.get('code')!;
}

const swap = (app: App, code: string) => ({
	code,
	code_verifier: app.verifier,
	state: app.state
});

const storedCodes = () => db.prepare('SELECT * FROM desktop_sign_in_codes').all<any>();

beforeAll(async () => {
	process.env.DATABASE_URL = 'memory://desktop-sign-in-test';
	process.env.AFTERHOUR_ALLOW_MOCK_AUTH = 'true';
	db = await getDb();
}, 120_000);

afterAll(async () => {
	await closeDb();
	process.env = saved;
});

beforeEach(async () => {
	resetRateLimits();
	process.env.AFTERHOUR_ALLOW_MOCK_AUTH = 'true';
	await db.prepare('DELETE FROM desktop_sign_in_codes').run();
	user = await createHumanAccount(db, { handle: `mac-${++count}`, display_name: 'Mac Person' });
});

describe('desktop sign-in', () => {
	it('signs the app in to the confirmed account', async () => {
		const app = appRequest();
		const page = await start(query(app));
		expect(page.data.account).toEqual({
			id: user.id,
			handle: user.handle,
			display_name: 'Mac Person'
		});

		const response = await confirm({ ...query(app), account: user.id, decision: 'confirm' });
		expect(response.status).toBe(303);
		const back = new URL(response.headers.get('location')!);
		expect(back.href.split('?')[0]).toBe('afterhour://auth/callback');
		expect([...back.searchParams.keys()].sort()).toEqual(['code', 'state']);
		expect(back.searchParams.get('state')).toBe(app.state);

		const code = back.searchParams.get('code')!;
		const previous = await createSession(db, user.id);
		const result = await exchange(swap(app, code), { cookie: previous });
		expect(result.status).toBe(200);
		expect(JSON.parse(result.text)).toEqual({ ok: true });
		expect((await resolveSessionUser(db, result.session))?.id).toBe(user.id);
		expect(await resolveSessionUser(db, previous)).toBeNull();
		expect(result.text).not.toContain(result.session!);
	});

	it('stores no code, state or verifier, and keeps one code per person for 60 seconds', async () => {
		const first = appRequest();
		const second = appRequest();
		const before = Date.now();
		const old = await confirmedCode(first);
		const code = await confirmedCode(second);
		const rows = await storedCodes();
		expect(rows).toHaveLength(1);
		expect(rows[0].code_hash).toBe(hashToken(code));
		const stored = JSON.stringify(rows);
		for (const secret of [code, old, second.state, second.verifier]) {
			expect(stored).not.toContain(secret);
		}
		const lifetime = Date.parse(rows[0].expires_at) - before;
		expect(lifetime).toBeGreaterThan(55_000);
		expect(lifetime).toBeLessThan(65_000);
		expect((await exchange(swap(first, old))).status).toBe(400);
	});

	it('gives the same answer for replayed, expired, unknown and mismatched codes', async () => {
		const failures: { status: number; text: string; session?: string }[] = [];

		// Replay
		const app = appRequest();
		const code = await confirmedCode(app);
		expect((await exchange(swap(app, code))).status).toBe(200);
		failures.push(await exchange(swap(app, code)));

		// Expired
		const late = appRequest();
		const request = { challenge: late.challenge, state: late.state };
		failures.push(
			await exchange(swap(late, await issueDesktopCode(db, user.id, request, Date.now() - 60_000)))
		);

		// Wrong verifier, wrong state and missing values. Each one spends the code.
		for (const wrong of [
			{ code_verifier: appRequest().verifier },
			{ state: appRequest().state },
			{ code_verifier: undefined },
			{ state: undefined }
		]) {
			const attempt = appRequest();
			const body = swap(attempt, await confirmedCode(attempt));
			failures.push(await exchange({ ...body, ...wrong }));
			failures.push(await exchange(body));
		}

		// Never existed, and not even a code
		failures.push(await exchange(swap(app, randomBytes(32).toString('base64url'))));
		failures.push(await exchange({}));
		failures.push(await exchange({ code: { $ne: null } }));

		for (const failure of failures) {
			expect(failure.status).toBe(400);
			expect(failure.text).toBe(failures[0].text);
			expect(failure.session).toBeUndefined();
		}
	});

	it('accepts a code at 59 seconds and refuses it at 60', async () => {
		const now = Date.now();
		for (const [age, ok] of [
			[59_999, true],
			[60_000, false]
		] as const) {
			const app = appRequest();
			const code = await issueDesktopCode(db, user.id, app, now);
			expect((await redeemDesktopCode(db, swap(app, code), now + age)) === user.id).toBe(ok);
		}
	});

	it('lets only one of several simultaneous exchanges through', async () => {
		const app = appRequest();
		const code = await confirmedCode(app);
		const results = await Promise.all(Array.from({ length: 8 }, () => exchange(swap(app, code))));
		expect(results.filter((r) => r.status === 200)).toHaveLength(1);
		expect(results.filter((r) => r.session)).toHaveLength(1);
	});

	it('clears expired codes of everyone when a code is made or used', async () => {
		const past = Date.now() - 120_000;
		const other = await createHumanAccount(db, { handle: `other-${count}` });
		await issueDesktopCode(db, other.id, appRequest(), past);
		await confirmedCode(appRequest());
		expect(await storedCodes()).toHaveLength(1);
		await issueDesktopCode(db, other.id, appRequest(), past);
		await exchange({ code: randomBytes(32).toString('base64url') });
		expect(await storedCodes()).toHaveLength(1);
	});

	it('sends a signed-out person to sign in and back to the same request', async () => {
		const app = appRequest();
		for (const [mock, login] of [
			['true', '/login'],
			['false', '/auth/login']
		]) {
			process.env.AFTERHOUR_ALLOW_MOCK_AUTH = mock;
			const { thrown } = await start(query(app), null);
			expect(thrown.status).toBe(303);
			const target = new URL(thrown.location, ORIGIN);
			expect(target.pathname).toBe(login);
			const next = new URL(target.searchParams.get('next')!, ORIGIN);
			expect(next.pathname).toBe('/auth/desktop/start');
			expect(Object.fromEntries(next.searchParams)).toEqual(query(app));
		}
	});

	it('asks again when the browser is signed out or changed account after the page was shown', async () => {
		const app = appRequest();
		const other = await createHumanAccount(db, { handle: `switch-${count}` });
		for (const as of [null, other]) {
			const response = await confirm(
				{ ...query(app), account: user.id, decision: 'confirm' },
				{ as }
			);
			expect(response.status).toBe(303);
			expect(response.headers.get('location')).toMatch(/^\/auth\/desktop\/start\?/);
		}
		expect(await storedCodes()).toHaveLength(0);
	});

	it('returns a refusal without a code when the person cancels', async () => {
		const app = appRequest();
		const response = await confirm({ ...query(app), account: user.id, decision: 'cancel' });
		expect(response.status).toBe(303);
		expect(response.headers.get('location')).toBe(
			`afterhour://auth/callback?error=access_denied&state=${app.state}`
		);
		expect(await storedCodes()).toHaveLength(0);
	});

	it('refuses suspended and deleted accounts, also after they confirmed', async () => {
		const suspended = appRequest();
		const code = await confirmedCode(suspended);
		await db
			.prepare('UPDATE users SET suspended_at = ? WHERE id = ?')
			.run(new Date().toISOString(), user.id);
		const banned = await exchange(swap(suspended, code));

		user = await createHumanAccount(db, { handle: `gone-${count}` });
		const deleted = appRequest();
		const lost = await confirmedCode(deleted);
		await db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
		const gone = await exchange(swap(deleted, lost));

		for (const result of [banned, gone]) {
			expect(result.status).toBe(400);
			expect(result.session).toBeUndefined();
		}
		expect(banned.text).toBe(gone.text);
		const sessions = await db.prepare('SELECT * FROM sessions WHERE user_id = ?').all(user.id);
		expect(sessions).toHaveLength(0);
	});

	it('refuses requests that did not come from a page of this site', async () => {
		const app = appRequest();
		const code = await confirmedCode(app);
		const foreign: Record<string, string>[] = [
			{ origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
			{ origin: 'https://sub.afterhour.test', 'sec-fetch-site': 'same-site' },
			{ origin: 'null' },
			{},
			{ origin: ORIGIN, 'sec-fetch-site': 'cross-site' }
		];
		for (const headers of foreign) {
			for (const decision of ['confirm', 'cancel']) {
				const fields = { ...query(appRequest()), account: user.id, decision };
				const response = await confirm(fields, { headers });
				expect(response.status).toBe(403);
				expect(response.headers.get('location')).toBeNull();
			}
			const result = await exchange(swap(app, code), { headers });
			expect(result.status).toBe(403);
			expect(result.session).toBeUndefined();
		}
		// None of that made a new code or spent the real one.
		expect(await storedCodes()).toHaveLength(1);
		expect((await exchange(swap(app, code))).status).toBe(200);
	});

	it('requires an S256 challenge and a state, and ignores any return address', async () => {
		const app = appRequest();
		const good = query(app);
		const bad: Record<string, string>[] = [
			{},
			{ ...good, code_challenge_method: 'plain' },
			{ code_challenge: app.challenge, state: app.state },
			{ ...good, code_challenge: 'short' },
			{ ...good, state: '' },
			{ ...good, state: 'short' },
			{ ...good, state: `${app.state}&code=x` }
		];
		for (const params of bad) {
			expect((await start(params)).thrown.status).toBe(400);
			const response = await confirm({ ...params, account: user.id, decision: 'confirm' });
			expect(response.status).toBe(400);
		}
		const response = await confirm({
			...good,
			account: user.id,
			decision: 'confirm',
			redirect_uri: 'https://evil.example',
			next: 'https://evil.example'
		});
		expect(response.headers.get('location')).toMatch(/^afterhour:\/\/auth\/callback\?code=/);
		expect(response.headers.get('location')).not.toContain('evil');
	});

	it('limits starting, confirming and exchanging', async () => {
		const app = appRequest();
		const fields = { ...query(app), account: user.id, decision: 'confirm' };
		for (let i = 0; i < RATE_LIMITS.desktop_sign_in_start.max; i++) {
			expect((await start(query(app))).data).toBeDefined();
		}
		expect((await start(query(app))).thrown.status).toBe(429);
		for (let i = 0; i < RATE_LIMITS.desktop_sign_in_confirm.max; i++) {
			expect((await confirm(fields)).status).toBe(303);
		}
		const limited = await confirm(fields);
		expect(limited.status).toBe(429);
		expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
		for (let i = 0; i < RATE_LIMITS.desktop_sign_in_exchange.max; i++) {
			expect((await exchange({})).status).toBe(400);
		}
		expect((await exchange({})).status).toBe(429);
	});

	it('keeps codes out of caches, referrers and frames', async () => {
		const app = appRequest();
		const page = await start(query(app));
		expect(page.headers['cache-control']).toBe('no-store');
		expect(page.headers['content-security-policy']).toBe("frame-ancestors 'none'");

		const response = await confirm({ ...query(app), account: user.id, decision: 'confirm' });
		applySecurityHeaders(response.headers);
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(response.headers.get('referrer-policy')).toBe('no-referrer');
		expect(response.headers.get('x-frame-options')).toBe('DENY');

		const result = await exchange({});
		expect(result.headers).toMatchObject({
			'cache-control': 'no-store',
			'referrer-policy': 'no-referrer'
		});
	});

	it('shows the account and both choices in every language', async () => {
		const { data } = await start(query(appRequest()));
		for (const locale of SUPPORTED_LOCALES) {
			const { body } = render(Page as any, { props: { data: { ...data, locale } } });
			expect(body).toContain(`(@${user.handle})`);
			expect(body).toContain(CATALOGS[locale]['desktopSignIn.warning']);
			expect(body).toContain(CATALOGS[locale]['desktopSignIn.cancel']);
			expect(body).toMatch(/<form method="POST" action="\/auth\/desktop\/confirm"/);
		}
	});
});
