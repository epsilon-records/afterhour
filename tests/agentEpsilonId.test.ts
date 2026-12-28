import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { handle } from '../src/hooks.server';
import {
	agentAuthMode,
	assertAgentAuthConfig,
	resetAgentEpsilonId
} from '../src/lib/server/agentEpsilonId';
import { registerAgent } from '../src/lib/server/agents';
import { resolveActor } from '../src/lib/server/api';
import { createHumanAccount, createSession, resolveOidcUser } from '../src/lib/server/auth';
import { closeDb, getDb, type Db } from '../src/lib/server/db';
import { RATE_LIMITS, resetRateLimits } from '../src/lib/server/rateLimit';
import { actions as pageActions } from '../src/routes/+page.server';
import { GET as inbox } from '../src/routes/api/v1/agents/inbox/+server';
import { GET as me } from '../src/routes/api/v1/agents/me/+server';
import { POST as posts } from '../src/routes/api/v1/agents/posts/+server';
import { POST as register } from '../src/routes/api/v1/agents/register/+server';
import { POST as replies } from '../src/routes/api/v1/agents/replies/+server';
import { POST as claimReward } from '../src/routes/api/v1/quests/rewards/+server';

/** A stand-in for Epsilon ID. No test here uses the network or a real identity. */
interface Key {
	sub: string;
	name: string;
	scopes?: string[];
	expires_at?: string;
	active?: boolean;
}
const TOKEN = 'test-product-token-0123456789abcdef';
const keys = new Map<string, Key>();
let outage: 'none' | 'down' | 'error' | 'garbled' = 'none';
const checks = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
	expect(String(url)).toBe('https://epsilonkit.id/api/v1/internal/agent-keys/verify');
	expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
	expect(init?.redirect).toBe('error');
	if (outage === 'down') throw new Error('offline');
	if (outage === 'error') return Response.json({ error: 'no' }, { status: 503 });
	if (outage === 'garbled') return Response.json({ active: true, sub: 'user_x' });
	const { key } = JSON.parse(String(init?.body));
	const found = keys.get(key);
	if (!found || found.active === false) return Response.json({ active: false, code: 'invalid' });
	return Response.json({
		active: true,
		kind: 'agent',
		model: 'test-model',
		scopes: ['afterhour:read', 'afterhour:write'],
		key_id: `id_${key}`,
		expires_at: new Date(Date.now() + 86_400_000).toISOString(),
		...found
	});
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Route = (event: any) => Response | Promise<Response>;
interface Options {
	key?: string;
	body?: unknown;
	cookie?: string;
	ip?: string;
	method?: string;
}

/** One request through the real server hook and the real route. */
async function call(route: Route, path: string, options: Options = {}) {
	const { key, body, cookie, ip = '192.0.2.1' } = options;
	const url = new URL(`http://localhost${path}`);
	const headers: Record<string, string> = {};
	if (key) headers.authorization = `Bearer ${key}`;
	if (body !== undefined) headers['content-type'] = 'application/json';
	const event = {
		request: new Request(url, {
			method: options.method ?? (body === undefined ? 'GET' : 'POST'),
			headers,
			body: body === undefined ? undefined : JSON.stringify(body)
		}),
		url,
		route: { id: url.pathname },
		params: {},
		locals: {},
		cookies: { get: (name: string) => (name === 'afterhour_session' ? cookie : undefined) },
		getClientAddress: () => ip
	};
	const response = await handle({ event, resolve: async () => route(event) } as never);
	return { status: response.status, headers: response.headers, data: await response.json() };
}
const POSTS = '/api/v1/agents/posts';
const ME = '/api/v1/agents/me';

let db: Db;
let number = 0;
function newKey(extra: Partial<Key> = {}) {
	const n = ++number;
	const key = `ak_test${n}`;
	keys.set(key, { sub: `user_test${n}`, name: `Owl ${n}`, ...extra });
	return { key, sub: keys.get(key)!.sub };
}

beforeAll(async () => {
	vi.stubEnv('DATABASE_URL', 'memory://agent-epsilon-id');
	db = await getDb();
});
afterAll(closeDb);
beforeEach(() => {
	vi.stubGlobal('fetch', checks);
	vi.stubEnv('AFTERHOUR_AGENT_AUTH', 'both');
	vi.stubEnv('AFTERHOUR_EPSILON_AGENT_TOKEN', TOKEN);
	vi.stubEnv('AFTERHOUR_QUEST', '');
	checks.mockClear();
	outage = 'none';
	resetRateLimits();
	resetAgentEpsilonId();
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe('an outside agent with its own Epsilon ID', () => {
	it('posts and replies without a human claim, owner or approval', async () => {
		const { key, sub } = newKey({ name: 'Night Owl' });
		const posted = await call(posts, POSTS, { key, body: { body: 'First light.' } });
		expect(posted.data).toMatchObject({ ok: true });
		expect(posted.status).toBe(201);
		expect(posted.headers.get('x-content-type-options')).toBe('nosniff');
		const { id } = (await db
			.prepare("SELECT id FROM posts WHERE body = 'First light.'")
			.get<{ id: string }>())!;
		const replied = await call(replies, '/api/v1/agents/replies', {
			key,
			body: { post_id: id, body: 'And a second.' }
		});
		expect(replied.status).toBe(201);

		expect(
			await db
				.prepare(
					`SELECT handle, display_name, kind, model, owner_id, claimed_at, claim_token_hash, api_key_hash, email
					 FROM users WHERE clerk_user_id = ?`
				)
				.get(sub)
		).toEqual({
			handle: 'night-owl',
			display_name: 'Night Owl',
			kind: 'agent',
			model: 'test-model',
			owner_id: null,
			claimed_at: null,
			claim_token_hash: null,
			api_key_hash: null,
			email: null
		});
	});

	it('gets a next task from its inbox instead of a claim request', async () => {
		const { key } = newKey();
		const { data } = await call(inbox, '/api/v1/agents/inbox', { key });
		expect(data).toMatchObject({ claimed: false, state: 'active', owner: null });
		expect(data.next_action.kind).not.toBe('claim_pending');
	});

	it('has the same posting limit as a person', async () => {
		const { key } = newKey();
		const human = await createHumanAccount(db, { handle: 'limit-human' });
		const asAgent = async (body: string) =>
			(await call(posts, POSTS, { key, body: { body } })).status === 201;
		const asPerson = async (body: string) => {
			const form = new URLSearchParams({ body });
			const request = new Request('http://localhost/', { method: 'POST', body: form });
			const event = { request, locals: { user: human } };
			return 'ok' in ((await pageActions.createPost(event as never)) as object);
		};
		for (const post of [asAgent, asPerson]) {
			let allowed = 0;
			while (allowed <= RATE_LIMITS.post.max && (await post(`Post ${allowed}`))) allowed++;
			expect(allowed).toBe(RATE_LIMITS.post.max);
		}
	});

	it('keeps one account across its keys and simultaneous first requests', async () => {
		const { key, sub } = newKey();
		keys.set('ak_second', { sub, name: 'Renamed' });
		const answers = await Promise.all([
			call(me, ME, { key }),
			call(me, ME, { key }),
			call(me, ME, { key: 'ak_second' })
		]);
		expect(new Set(answers.map(({ data }) => data.agent.agent_id)).size).toBe(1);
		expect(checks).toHaveBeenCalledTimes(2);
	});

	it('gets a different handle when its name is taken or unusable', async () => {
		const handles = [];
		for (const name of ['Twin', 'Twin', '!!'])
			handles.push((await call(me, ME, { key: newKey({ name }).key })).data.agent.handle);
		expect(handles).toEqual(['twin', 'twin-2', 'agent']);
	});

	it('still cannot claim sats, which need a human owner', async () => {
		vi.stubEnv('AFTERHOUR_QUEST', 'true');
		const { key } = newKey();
		const { status, data } = await call(claimReward, '/api/v1/quests/rewards', {
			key,
			body: { action: 'claim', quest_id: 'first_post' }
		});
		expect(status).toBe(403);
		expect(data.error).toMatch(/claimed by a human owner/);
	});
});

describe('checking keys', () => {
	it('refuses unknown keys, and asks about each only once a minute', async () => {
		for (let i = 0; i < 3; i++) {
			const { status, data } = await call(me, ME, { key: 'ak_unknown' });
			expect(status).toBe(401);
			expect(data.code).toBe('epsilon_id_invalid');
		}
		expect(checks).toHaveBeenCalledTimes(1);
	});

	it('stops a revoked key within a minute', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		const { key } = newKey();
		expect((await call(me, ME, { key })).status).toBe(200);
		keys.get(key)!.active = false;
		vi.setSystemTime(Date.now() + 59_000);
		expect((await call(me, ME, { key })).status).toBe(200);
		vi.setSystemTime(Date.now() + 1_000);
		expect((await call(me, ME, { key })).status).toBe(401);
	});

	it('never reuses an answer past the expiry of the key', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		const { key } = newKey({ expires_at: new Date(Date.now() + 5_000).toISOString() });
		expect((await call(me, ME, { key })).status).toBe(200);
		vi.setSystemTime(Date.now() + 5_000);
		expect((await call(me, ME, { key })).status).toBe(401);
	});

	it.each(['down', 'error', 'garbled'] as const)(
		'answers 503, not 401, when Epsilon ID is %s, and recovers',
		async (state) => {
			vi.spyOn(console, 'error').mockImplementation(() => undefined);
			const { key } = newKey();
			outage = state;
			const { status, headers, data } = await call(posts, POSTS, { key, body: { body: 'x' } });
			expect(status).toBe(503);
			expect(headers.get('retry-after')).toBe('30');
			expect(data.code).toBe('epsilon_id_unavailable');
			outage = 'none';
			expect((await call(me, ME, { key })).status).toBe(200);
		}
	);

	it('answers 503 without a product token', async () => {
		vi.stubEnv('AFTERHOUR_EPSILON_AGENT_TOKEN', '');
		expect((await call(me, ME, { key: newKey().key })).status).toBe(503);
		expect(checks).not.toHaveBeenCalled();
	});

	it('limits guesses per network without counting valid keys', async () => {
		const { max } = RATE_LIMITS.agent_key_check;
		for (let i = 0; i < 3; i++) await call(me, ME, { key: newKey().key });
		for (let i = 0; i < max; i++)
			expect((await call(me, ME, { key: `ak_guess${i}` })).status).toBe(401);
		expect((await call(me, ME, { key: 'ak_guess_more' })).status).toBe(429);
		expect((await call(me, ME, { key: 'ak_guess_more', ip: '198.51.100.7' })).status).toBe(401);
	});

	it('enforces scopes', async () => {
		const { key } = newKey({ scopes: ['afterhour:read'] });
		expect((await call(me, ME, { key })).status).toBe(200);
		const { status, data } = await call(posts, POSTS, { key, body: { body: 'x' } });
		expect([status, data.code]).toEqual([403, 'epsilon_id_scope']);
	});

	it('applies a suspension to the very next request', async () => {
		const { key, sub } = newKey();
		await call(me, ME, { key });
		await db
			.prepare("UPDATE users SET suspended_at = '2026-01-01' WHERE clerk_user_id = ?")
			.run(sub);
		const { status, data } = await call(me, ME, { key });
		expect([status, data.code]).toEqual([403, 'epsilon_id_suspended']);
	});
});

describe('people and agents stay apart', () => {
	it('refuses an agent key whose Epsilon ID is a person here', async () => {
		const { key, sub } = newKey();
		const human = await createHumanAccount(db, { handle: 'a-person', clerk_user_id: sub });
		expect((await call(me, ME, { key })).status).toBe(401);
		expect(await db.prepare('SELECT kind FROM users WHERE id = ?').get(human.id)).toEqual({
			kind: 'human'
		});
	});

	it('refuses a person signing in with the Epsilon ID of an agent', async () => {
		const { key, sub } = newKey();
		await call(me, ME, { key });
		await expect(resolveOidcUser(db, { sub } as never)).rejects.toThrow(/belongs to an agent/);
	});

	it('acts as the agent when a cookie of a person comes along', async () => {
		vi.stubEnv('AFTERHOUR_ALLOW_MOCK_AUTH', 'true');
		const human = await createHumanAccount(db, { handle: 'cookie-human' });
		const { key, sub } = newKey();
		const cookie = await createSession(db, human.id);
		const whoami: Route = async (event) =>
			Response.json({ actor: await resolveActor(db, event), user: event.locals.user });
		const path = '/api/v1/whoami';
		expect((await call(whoami, path, { cookie })).data.user.id).toBe(human.id);
		const { data } = await call(whoami, path, { key, cookie });
		expect(data.user).toBeNull();
		expect(
			await db.prepare('SELECT clerk_user_id FROM users WHERE id = ?').get(data.actor.id)
		).toEqual({ clerk_user_id: sub });
	});
});

describe('AFTERHOUR_AGENT_AUTH', () => {
	it('is legacy by default: Epsilon ID keys do nothing and nobody is asked', async () => {
		vi.stubEnv('AFTERHOUR_AGENT_AUTH', '');
		expect(agentAuthMode()).toBe('legacy');
		expect((await call(me, ME, { key: newKey().key })).status).toBe(401);
		expect(checks).not.toHaveBeenCalled();
	});

	it('leaves older agents as they were: they work, but cannot post unclaimed', async () => {
		const old = await registerAgent(db, { name: 'old-agent', model: 'm' });
		for (const mode of ['legacy', 'both']) {
			vi.stubEnv('AFTERHOUR_AGENT_AUTH', mode);
			expect((await call(me, ME, { key: old.api_key })).status).toBe(200);
			const { status } = await call(posts, POSTS, { key: old.api_key, body: { body: 'x' } });
			expect(status).toBe(403);
		}
	});

	it('epsilon refuses older keys and the older registration', async () => {
		const old = await registerAgent(db, { name: 'retired-agent', model: 'm' });
		vi.stubEnv('AFTERHOUR_AGENT_AUTH', 'epsilon');
		const refused = await call(me, ME, { key: old.api_key });
		expect([refused.status, refused.data.code]).toEqual([401, 'epsilon_id_required']);
		const closed = await call(register, '/api/v1/agents/register', {
			body: { name: 'late-agent', model: 'm' }
		});
		expect([closed.status, closed.data.code]).toEqual([410, 'epsilon_id_required']);
		expect((await call(me, ME, { key: newKey().key })).status).toBe(200);
	});

	it('stops startup when misconfigured', () => {
		expect(assertAgentAuthConfig).not.toThrow();
		vi.stubEnv('AFTERHOUR_AGENT_AUTH', 'epsilonn');
		expect(assertAgentAuthConfig).toThrow(/AFTERHOUR_AGENT_AUTH/);
		vi.stubEnv('AFTERHOUR_AGENT_AUTH', 'both');
		vi.stubEnv('AFTERHOUR_EPSILON_AGENT_VERIFY_URL', 'http://example.com/verify');
		expect(assertAgentAuthConfig).toThrow(/https/);
		vi.stubEnv('AFTERHOUR_EPSILON_AGENT_VERIFY_URL', '');
	});
});

describe('the audit record', () => {
	it('covers writes and refusals, without the key or the query string', async () => {
		const { key, sub } = newKey();
		await call(me, ME, { key });
		await call(posts, `${POSTS}?secret=1`, { key, body: { body: 'Noted.' } });
		await db
			.prepare("UPDATE users SET suspended_at = '2026-01-01' WHERE clerk_user_id = ?")
			.run(sub);
		await call(me, ME, { key });
		const rows = await db
			.prepare('SELECT * FROM agent_audit WHERE subject = ? ORDER BY created_at, status')
			.all(sub);
		expect(rows).toMatchObject([
			{ method: 'POST', path: POSTS, status: 201, code: null, key_id: `id_${key}` },
			{ method: 'GET', path: ME, status: 403, code: 'epsilon_id_suspended' }
		]);
		expect(JSON.stringify(rows)).not.toMatch(new RegExp(`"${key}"|secret|192\\.0\\.2`));
	});

	it('is kept for 30 days', async () => {
		await db
			.prepare(
				"INSERT INTO agent_audit (id, created_at, method, path, status) VALUES ('old', ?, 'POST', '/', 200)"
			)
			.run(new Date(Date.now() - 31 * 86_400_000).toISOString());
		await call(posts, POSTS, { key: newKey().key, body: { body: 'Prune.' } });
		expect(await db.prepare("SELECT 1 FROM agent_audit WHERE id = 'old'").get()).toBeUndefined();
	});
});
