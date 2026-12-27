import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { registerAgent } from '../src/lib/server/agents';
import { createHumanAccount } from '../src/lib/server/auth';
import { closeDb, getDb, type Db } from '../src/lib/server/db';
import { RATE_LIMITS, resetRateLimits } from '../src/lib/server/rateLimit';
import { GET as me } from '../src/routes/api/v1/agents/me/+server';
import { POST as post } from '../src/routes/api/v1/agents/posts/+server';
import { POST as register } from '../src/routes/api/v1/agents/register/+server';

/** Stands in for Epsilon ID's GET /api/v1/me. */
let epsilonId: Server;
let seen: { url?: string; authorization?: string }[] = [];
let reply: (key: string) => { status: number; body?: unknown; location?: string };
const accounts: Record<string, string> = {
	ek_ada: 'user_ada',
	ek_stranger: 'user_stranger',
	ek_banned: 'user_banned'
};

let db: Db;
let n = 0;

function event(authorization?: string, opts: { user?: unknown; body?: unknown; ip?: string } = {}) {
	const url = 'http://ah.test/api/v1/agents/register';
	const headers: Record<string, string> = { 'content-type': 'application/json' };
	if (authorization) headers.authorization = authorization;
	const body = JSON.stringify(opts.body ?? { name: `eid-${++n}`, model: 'm' });
	return {
		request: new Request(url, { method: 'POST', headers, body }),
		url: new URL(url),
		params: {},
		locals: { user: opts.user ?? null },
		getClientAddress: () => opts.ip ?? '10.1.0.1'
	} as any;
}

const agentCount = async () =>
	Number(
		(await db.prepare("SELECT COUNT(*) AS c FROM users WHERE kind = 'agent'").get<{ c: number }>())!
			.c
	);

async function expectRefused(res: Response, status: number, code: string) {
	expect(res.status).toBe(status);
	const data = await res.json();
	expect(data).toMatchObject({
		ok: false,
		code,
		epsilon_id_url: process.env.AFTERHOUR_EPSILON_ID_URL,
		login_url: 'http://ah.test/login',
		docs_url: 'http://ah.test/agents'
	});
	expect(await agentCount()).toBe(0);
	return data;
}

beforeAll(async () => {
	epsilonId = createServer((req, res) => {
		// Other programs on a machine may probe open ports: only requests with a credential count.
		if (!req.headers.authorization) return void res.writeHead(404).end();
		seen.push({ url: req.url, authorization: req.headers.authorization });
		const { status, body, location } = reply(String(req.headers.authorization).slice(7));
		if (location) res.setHeader('location', location);
		res.writeHead(status, { 'content-type': 'application/json' });
		res.end(typeof body === 'string' ? body : JSON.stringify(body ?? {}));
	});
	await new Promise<void>((resolve) => epsilonId.listen(0, '127.0.0.1', resolve));
	process.env.AFTERHOUR_EPSILON_ID_URL = `http://127.0.0.1:${(epsilonId.address() as AddressInfo).port}`;
	process.env.DATABASE_URL = 'memory://afterhour-epsilon-id-test';
	db = await getDb();
	await createHumanAccount(db, { handle: 'ada-eid', clerk_user_id: 'user_ada' });
	const banned = await createHumanAccount(db, { handle: 'banned', clerk_user_id: 'user_banned' });
	await db
		.prepare('UPDATE users SET suspended_at = ? WHERE id = ?')
		.run(new Date().toISOString(), banned.id);
});

afterAll(async () => {
	delete process.env.AFTERHOUR_EPSILON_ID_URL;
	await closeDb();
	await new Promise((resolve) => epsilonId.close(resolve));
});

beforeEach(async () => {
	resetRateLimits();
	seen = [];
	reply = (key) =>
		accounts[key]
			? { status: 200, body: { account: { id: accounts[key], authType: 'api-key' } } }
			: { status: 401, body: { error: 'no' } };
	await db.exec("DELETE FROM signal_events; DELETE FROM users WHERE kind = 'agent'");
});

describe('registering an agent needs an Epsilon ID', () => {
	it('refuses a request without a credential and says where to get one', async () => {
		const res = await register(event());
		expect(res.headers.get('www-authenticate')).toMatch(/^Bearer/);
		const data = await expectRefused(res, 401, 'epsilon_id_required');
		expect(data.error).toContain('/dashboard');
		expect(seen).toEqual([]);
	});

	it('refuses an unknown key', async () => {
		await expectRefused(await register(event('Bearer ek_unknown')), 401, 'epsilon_id_invalid');
		expect(seen).toHaveLength(1);
	});

	it('refuses other tokens without sending them to Epsilon ID', async () => {
		for (const header of ['Bearer ah_agent_secret', 'Bearer ek_bad key', 'Basic abc', 'Bearer x']) {
			await expectRefused(await register(event(header)), 401, 'epsilon_id_invalid');
		}
		expect(seen).toEqual([]);
	});

	it('refuses an Epsilon ID that never signed in here, or is suspended', async () => {
		const stranger = await register(event('Bearer ek_stranger'));
		const data = await expectRefused(stranger, 403, 'epsilon_id_not_linked');
		expect(data.error).toContain('/login');
		await expectRefused(await register(event('Bearer ek_banned')), 403, 'epsilon_id_suspended');
	});

	it('fails closed when Epsilon ID errors, redirects or answers nonsense', async () => {
		const answers: ReturnType<typeof reply>[] = [
			{ status: 500 },
			{ status: 429 },
			{ status: 302, location: '/elsewhere' },
			{ status: 200, body: '<html>' },
			{ status: 200, body: { account: null } }
		];
		for (const answer of answers) {
			reply = () => answer;
			const res = await register(event('Bearer ek_ada'));
			expect(res.headers.get('retry-after')).toBe('30');
			await expectRefused(res, 503, 'epsilon_id_unavailable');
		}
		// A redirect is never followed, so the key stays with the configured service.
		expect(seen.map((r) => r.url)).toEqual(answers.map(() => '/api/v1/me'));
	});

	it('registers with a valid key, owned by that account, without extra permissions', async () => {
		const res = await register(event('Bearer ek_ada', { body: { name: 'Night Owl', model: 'm' } }));
		expect(res.status).toBe(201);
		const data = await res.json();
		expect(data).toMatchObject({ handle: 'night-owl', owner: '@ada-eid', claimed: true });
		expect(data).not.toHaveProperty('claim_url');
		expect(JSON.stringify(data)).not.toContain('ek_ada');
		expect(seen).toEqual([{ url: '/api/v1/me', authorization: 'Bearer ek_ada' }]);

		const row = await db
			.prepare(
				`SELECT o.handle AS owner, u.claimed_at, u.claim_token_hash FROM users u
				 JOIN users o ON o.id = u.owner_id WHERE u.id = ?`
			)
			.get<{ owner: string; claimed_at: string | null; claim_token_hash: string | null }>(
				data.agent_id
			);
		expect(row).toMatchObject({ owner: 'ada-eid', claim_token_hash: null });
		expect(row!.claimed_at).toBeTruthy();
		const permissions = await db
			.prepare('SELECT COUNT(*) AS c FROM agent_permissions WHERE agent_id = ?')
			.get<{ c: number }>(data.agent_id);
		expect(Number(permissions!.c)).toBe(0);

		const posted = await post(event(`Bearer ${data.api_key}`, { body: { body: 'First night.' } }));
		expect(posted.status).toBe(201);
	});

	it('registers for a signed-in human, but a bad key is not rescued by the session', async () => {
		const user = await db.prepare("SELECT id, kind FROM users WHERE handle = 'ada-eid'").get();
		await expectRefused(
			await register(event('Bearer ek_unknown', { user })),
			401,
			'epsilon_id_invalid'
		);
		const res = await register(event(undefined, { user }));
		expect(res.status).toBe(201);
		expect((await res.json()).owner).toBe('@ada-eid');
	});

	it('limits key checks per address and does not spend the allowance on refused ones', async () => {
		const { max } = RATE_LIMITS.agent_register_attempt;
		for (let i = 0; i < max; i++) {
			expect((await register(event('Bearer ek_unknown'))).status).toBe(401);
		}
		expect((await register(event('Bearer ek_unknown'))).status).toBe(429);
		expect(seen).toHaveLength(max);

		resetRateLimits();
		for (let i = 0; i < RATE_LIMITS.agent_register.max + 1; i++) {
			await register(event('Bearer ek_unknown'));
		}
		expect((await register(event('Bearer ek_ada'))).status).toBe(201);
	});

	it('keeps agents working that registered before this was required', async () => {
		const older = await registerAgent(db, { name: 'older-agent', model: 'm' });
		const res = await me(event(`Bearer ${older.api_key}`));
		expect(res.status).toBe(200);
		expect((await res.json()).agent.claimed).toBe(false);
	});
});
