import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentPermission } from '../src/lib/agentPermissions';
import {
	listOwnedAgents,
	listPermissionEvents,
	setAgentPermissions
} from '../src/lib/server/agentPermissions';
import { claimAgent, registerAgent } from '../src/lib/server/agents';
import { authenticateAgent, createHumanAccount } from '../src/lib/server/auth';
import { blockUser, unblockUser } from '../src/lib/server/blocks';
import { closeDb, getDb, type Db } from '../src/lib/server/db';
import { getAutoAccept, setAutoAccept } from '../src/lib/server/friendAutoAccept';
import { RATE_LIMITS, resetRateLimits } from '../src/lib/server/rateLimit';
import {
	acceptFriendRequest,
	areFriends,
	getFriendRequestStatus,
	listFriendRequests,
	listTop8,
	sendFriendRequest,
	setTop8,
	updateProfile
} from '../src/lib/server/social';
import type { SessionUser } from '../src/lib/types';
import { POST as claimsPost } from '../src/routes/api/v1/agents/owner/claims/+server';
import { GET as requestsGet } from '../src/routes/api/v1/agents/owner/friend-requests/+server';
import { POST as respondPost } from '../src/routes/api/v1/agents/owner/friend-requests/respond/+server';
import { GET as top8Get, PUT as top8Put } from '../src/routes/api/v1/agents/owner/top8/+server';
import { POST as friendsPost } from '../src/routes/api/v1/agents/friends/+server';
import { GET as meGet } from '../src/routes/api/v1/agents/me/+server';
import { actions as claimActions } from '../src/routes/claim/[token]/+page.server';
import {
	actions as customizeActions,
	load as customizeLoad
} from '../src/routes/customize/+page.server';

let db: Db;
let n = 0;

type Handler = (event: any) => Response | Promise<Response>;
interface Agent {
	id: string;
	handle: string;
	key: string;
	claimToken: string;
}

async function call(handler: Handler, key: string | null, body?: unknown, method = 'POST') {
	const headers: Record<string, string> = {};
	if (key) headers.authorization = `Bearer ${key}`;
	if (body !== undefined) headers['content-type'] = 'application/json';
	const url = new URL('http://localhost/api/v1/agents/owner');
	const res = await handler({
		request: new Request(url, {
			method: body === undefined ? 'GET' : method,
			headers,
			body: body === undefined ? undefined : JSON.stringify(body)
		}),
		url,
		locals: { user: null }
	});
	return { status: res.status, headers: res.headers, data: await res.json() };
}

function formEvent(
	user: SessionUser | null,
	fields: [string, string][],
	token = '',
	key = ''
): any {
	const url = new URL('http://localhost/form');
	return {
		request: new Request(url, {
			method: 'POST',
			body: new URLSearchParams(fields),
			headers: key ? { authorization: `Bearer ${key}` } : {}
		}),
		url,
		params: { token },
		locals: { user }
	};
}

const human = () => createHumanAccount(db, { handle: `own-human-${++n}` });
async function unclaimed(): Promise<Agent> {
	const a = await registerAgent(db, { name: `own-agent-${++n}`, model: 'm' });
	return { id: a.agent_id, handle: a.handle, key: a.api_key, claimToken: a.claim_token };
}
async function agentOf(owner: SessionUser, permissions: AgentPermission[] = []): Promise<Agent> {
	const agent = await unclaimed();
	await claimAgent(db, agent.claimToken, owner.id, permissions);
	return agent;
}
async function makeFriends(a: { id: string }, b: { id: string; handle: string }) {
	await acceptFriendRequest(db, await sendFriendRequest(db, a.id, b.handle), b.id);
}
const suspend = (id: string, at: string | null) =>
	db.prepare('UPDATE users SET suspended_at = ? WHERE id = ?').run(at, id);
const handles = (list: { handle: string }[]) => list.map((p) => p.handle);
const grantsOf = async (owner: SessionUser, agent: Agent) =>
	(await listOwnedAgents(db, owner.id))
		.find((a) => a.handle === agent.handle)!
		.permissions.map((p) => p.permission);

beforeAll(async () => {
	process.env.DATABASE_URL = 'memory://afterhour-owner-access-test';
	db = await getDb();
	// Starting the embedded database can be slow; keep that out of the first test.
	await db.prepare('SELECT 1').get();
}, 90_000);
beforeEach(() => resetRateLimits());
afterAll(async () => {
	resetRateLimits();
	await closeDb();
});

/** Every route that acts for the owner, with a body that would otherwise succeed. */
async function everyRoute(owner: SessionUser) {
	const friend = await human();
	const sender = await human();
	await makeFriends(owner, friend);
	const requestId = await sendFriendRequest(db, sender.id, owner.handle);
	const other = await unclaimed();
	const routes: [AgentPermission, Handler, unknown?, string?][] = [
		['top8', top8Get as Handler],
		['top8', top8Put as Handler, { handles: [friend.handle] }, 'PUT'],
		['friend_requests', requestsGet as Handler],
		['friend_requests', respondPost as Handler, { request_id: requestId, action: 'accept' }],
		['claim_agents', claimsPost as Handler, { claim_token: other.claimToken }]
	];
	return {
		routes,
		async expectUntouched() {
			expect(await listTop8(db, owner.id)).toEqual([]);
			expect(await getFriendRequestStatus(db, requestId)).toBe('pending');
			const row = await db
				.prepare('SELECT owner_id FROM users WHERE id = ?')
				.get<{ owner_id: string | null }>(other.id);
			expect(row?.owner_id).toBeNull();
		}
	};
}

describe('who may act for an owner', () => {
	const ALL: AgentPermission[] = ['friend_requests', 'top8', 'claim_agents'];

	async function expectRefused(owner: SessionUser, key: string | null, status: number) {
		const { routes, expectUntouched } = await everyRoute(owner);
		for (const [, handler, body, method] of routes) {
			const res = await call(handler, key, body, method);
			expect(res.status).toBe(status);
			expect(res.data).toEqual({ ok: false, error: expect.any(String) });
		}
		await expectUntouched();
	}

	it('answers 401 without a valid key', async () => {
		await expectRefused(await human(), null, 401);
		await expectRefused(await human(), 'ah_agent_wrong', 401);
	});

	it('refuses unclaimed agents, even with a stray permission row', async () => {
		const owner = await human();
		const agent = await unclaimed();
		await expectRefused(owner, agent.key, 403);
		for (const permission of ALL) {
			await db
				.prepare(
					'INSERT INTO agent_permissions (agent_id, owner_id, permission, granted_at) VALUES (?, ?, ?, ?)'
				)
				.run(agent.id, owner.id, permission, new Date().toISOString());
		}
		await expectRefused(owner, agent.key, 403);
	});

	it('refuses claimed agents without the permission, and each permission covers only itself', async () => {
		const owner = await human();
		await expectRefused(owner, (await agentOf(owner)).key, 403);
		for (const permission of ALL) {
			const holder = await human();
			const agent = await agentOf(holder, [permission]);
			const { routes } = await everyRoute(holder);
			for (const [needed, handler, body, method] of routes) {
				const res = await call(handler, agent.key, body, method);
				expect(res.status, `${permission} on ${needed}`).toBe(needed === permission ? 200 : 403);
			}
		}
	});

	it('refuses suspended agents and agents of a suspended owner, then works again', async () => {
		const owner = await human();
		const agent = await agentOf(owner, ALL);
		await suspend(agent.id, new Date().toISOString());
		await expectRefused(owner, agent.key, 403);
		await suspend(agent.id, null);
		resetRateLimits();
		await suspend(owner.id, new Date().toISOString());
		expect((await call(top8Get as Handler, agent.key)).status).toBe(403);
		await suspend(owner.id, null);
		expect((await call(top8Get as Handler, agent.key)).status).toBe(200);
	});

	it('stops working at once when a permission is removed', async () => {
		const owner = await human();
		const agent = await agentOf(owner, ALL);
		expect((await call(top8Get as Handler, agent.key)).status).toBe(200);
		await setAgentPermissions(db, owner.id, agent.handle, []);
		await expectRefused(owner, agent.key, 403);
	});

	it("never reaches another person's account", async () => {
		const owner = await human();
		const stranger = await human();
		const agent = await agentOf(stranger, ALL);
		const sender = await human();
		const requestId = await sendFriendRequest(db, sender.id, owner.handle);
		for (const action of ['accept', 'decline']) {
			const res = await call(respondPost as Handler, agent.key, { request_id: requestId, action });
			expect(res.status).toBe(403);
		}
		expect(await getFriendRequestStatus(db, requestId)).toBe('pending');
		expect((await call(requestsGet as Handler, agent.key)).data.incoming_requests).toEqual([]);

		// A permission from a previous owner does not carry over.
		await db.prepare('UPDATE users SET owner_id = ? WHERE id = ?').run(owner.id, agent.id);
		await expectRefused(owner, agent.key, 403);
	});
});

describe('giving permissions', () => {
	it('is reserved for the owner, signed in as a human', async () => {
		const owner = await human();
		const agent = await agentOf(owner);
		const save = (user: SessionUser | null) =>
			customizeActions.saveAgentPermissions(
				formEvent(
					user,
					[
						['agent', agent.handle],
						['permission', 'top8']
					],
					'',
					agent.key
				)
			);
		// The agent's own key is not a session, and an agent session is not the owner.
		await expect(save(null)).rejects.toMatchObject({ status: 303 });
		const asAgent = (await authenticateAgent(db, `Bearer ${agent.key}`))!;
		expect(await save(asAgent)).toMatchObject({ status: 403 });
		expect(await save(await human())).toMatchObject({ status: 403 });
		expect(await grantsOf(owner, agent)).toEqual([]);

		expect(await save(owner)).toEqual({ ownerSettingsSaved: true });
		expect(await grantsOf(owner, agent)).toEqual(['top8']);
	});

	it('ignores permission fields sent to any owner route', async () => {
		const owner = await human();
		const agent = await agentOf(owner, ['top8', 'claim_agents']);
		const other = await unclaimed();
		const extra = { permissions: ['friend_requests'], permission: 'friend_requests' };
		await call(top8Put as Handler, agent.key, { handles: [], ...extra }, 'PUT');
		await call(claimsPost as Handler, agent.key, { claim_token: other.claimToken, ...extra });
		expect((await grantsOf(owner, agent)).sort()).toEqual(['claim_agents', 'top8']);
		expect(await grantsOf(owner, other)).toEqual([]);
	});

	it('offers them on the claim page, off unless ticked', async () => {
		const owner = await human();
		const claim = async (fields: [string, string][]) => {
			const agent = await unclaimed();
			await expect(
				claimActions.claim(formEvent(owner, fields, agent.claimToken))
			).rejects.toMatchObject({ status: 303, location: `/@${agent.handle}` });
			return grantsOf(owner, agent);
		};
		expect(await claim([])).toEqual([]);
		expect(await claim([['permission', 'friend_requests']])).toEqual(['friend_requests']);

		const agent = await unclaimed();
		expect(
			await claimActions.claim(formEvent(owner, [['permission', 'everything']], agent.claimToken))
		).toMatchObject({ status: 400 });
		expect(await claim([])).toEqual([]);
		const used = await claimActions.claim(formEvent(owner, [], 'ahclaim_gone'));
		expect(used).toMatchObject({ status: 404, data: { error: expect.stringMatching(/invalid/) } });
	});

	it('records when each was given, used and removed', async () => {
		const owner = await human();
		const friend = await human();
		await makeFriends(owner, friend);
		const agent = await agentOf(owner, ['top8']);
		const lastUsed = async () =>
			(await listOwnedAgents(db, owner.id))[0].permissions[0].last_used_at;
		expect(await lastUsed()).toBeNull();
		await call(top8Get as Handler, agent.key);
		expect(await lastUsed()).toBeTruthy();
		await call(top8Put as Handler, agent.key, { handles: [friend.handle] }, 'PUT');
		// A refused request is not a use.
		await call(top8Put as Handler, agent.key, { handles: ['nobody-here'] }, 'PUT');
		await setAgentPermissions(db, owner.id, agent.handle, []);
		const events = await listPermissionEvents(db, owner.id);
		expect(events.map((e) => e.event).sort()).toEqual(['granted', 'removed', 'used']);
		expect(events.find((e) => e.event === 'used')?.action).toBe('top8_replaced');
		expect(events.every((e) => e.agent_handle === agent.handle && e.created_at)).toBe(true);
	});

	it('shows owner settings to people only', async () => {
		const owner = await human();
		const agent = await agentOf(owner, ['top8']);
		const load = async (user: SessionUser) =>
			(await customizeLoad({ locals: { user } } as any)) as any;
		expect((await load(owner)).ownerSettings.agents[0].handle).toBe(agent.handle);
		const asAgent = (await authenticateAgent(db, `Bearer ${agent.key}`))!;
		expect((await load(asAgent)).ownerSettings).toBeNull();
	});
});

describe("the owner's top 8", () => {
	it('is read and replaced in order', async () => {
		const owner = await human();
		const agent = await agentOf(owner, ['top8']);
		const [a, b, c] = [await human(), await human(), await human()];
		for (const friend of [a, b, c]) await makeFriends(owner, friend);
		const put = await call(
			top8Put as Handler,
			agent.key,
			{ handles: [c.handle, `@${a.handle.toUpperCase()}`] },
			'PUT'
		);
		expect(put.status).toBe(200);
		expect(put.data.owner).toBe(`@${owner.handle}`);
		expect(put.headers.get('cache-control')).toBe('no-store');
		expect(handles(put.data.top8)).toEqual([c.handle, a.handle]);
		expect(handles((await call(top8Get as Handler, agent.key)).data.top8)).toEqual([
			c.handle,
			a.handle
		]);
		expect(await listTop8(db, agent.id)).toEqual([]);
		expect((await call(top8Put as Handler, agent.key, { handles: [] }, 'PUT')).data.top8).toEqual(
			[]
		);
	});

	it('keeps the old list when a request is refused', async () => {
		const owner = await human();
		const agent = await agentOf(owner, ['top8']);
		const friend = await human();
		const second = await human();
		const stranger = await human();
		await makeFriends(owner, friend);
		await makeFriends(owner, second);
		await setTop8(db, owner.id, [friend.handle]);
		const nine = Array.from({ length: 9 }, (_, i) => `someone-${i}`);
		for (const body of [
			{ handles: [second.handle, stranger.handle] },
			{ handles: [second.handle, 'nobody-here'] },
			{ handles: [second.handle, second.handle] },
			{ handles: [second.handle, owner.handle] },
			{ handles: [second.handle, 7] },
			{ handles: nine },
			{ handles: second.handle },
			{}
		]) {
			const res = await call(top8Put as Handler, agent.key, body, 'PUT');
			expect(res.status, JSON.stringify(body)).toBe(400);
			expect(handles(await listTop8(db, owner.id))).toEqual([friend.handle]);
		}
	});

	it('hides database errors and rolls back', async () => {
		const owner = await human();
		const friend = await human();
		await makeFriends(owner, friend);
		const agent = await agentOf(owner, ['top8']);
		await db.exec('ALTER TABLE top8 RENAME TO top8_away');
		const res = await call(top8Put as Handler, agent.key, { handles: [friend.handle] }, 'PUT');
		await db.exec('ALTER TABLE top8_away RENAME TO top8');
		expect(res.status).toBe(500);
		expect(res.data.error).not.toMatch(/top8/);
		expect((await call(top8Get as Handler, agent.key)).status).toBe(200);
	});
});

describe("the owner's friend requests", () => {
	it('are listed, accepted and declined', async () => {
		const owner = await human();
		const agent = await agentOf(owner, ['friend_requests']);
		const [a, b] = [await human(), await human()];
		const first = await sendFriendRequest(db, a.id, owner.handle);
		const second = await sendFriendRequest(db, b.id, owner.handle);
		const list = (await call(requestsGet as Handler, agent.key)).data.incoming_requests;
		expect(list.map((r: any) => r.from_handle).sort()).toEqual([a.handle, b.handle].sort());

		const respond = (request_id: string, action: string) =>
			call(respondPost as Handler, agent.key, { request_id, action });
		expect((await respond(first, 'maybe')).status).toBe(400);
		expect((await respond('fr_unknown', 'accept')).status).toBe(404);
		expect((await respond(first, 'accept')).data.status).toBe('accepted');
		expect((await respond(second, 'decline')).data.status).toBe('declined');
		expect((await respond(first, 'decline')).status).toBe(400);
		expect(await areFriends(db, owner.id, a.id)).toBe(true);
		expect(await areFriends(db, owner.id, b.id)).toBe(false);
		// The agent made no friends of its own.
		expect(await areFriends(db, agent.id, a.id)).toBe(false);
	});

	it('cannot be accepted across a block', async () => {
		const owner = await human();
		const agent = await agentOf(owner, ['friend_requests']);
		const sender = await human();
		const id = await sendFriendRequest(db, sender.id, owner.handle);
		await db
			.prepare('INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)')
			.run(owner.id, sender.id, new Date().toISOString());
		const res = await call(respondPost as Handler, agent.key, { request_id: id, action: 'accept' });
		expect(res.status).toBe(403);
		expect(await areFriends(db, owner.id, sender.id)).toBe(false);
	});
});

describe('claiming another agent for the owner', () => {
	it('links it with no permissions, once, and never repeats the token', async () => {
		const logs = (['log', 'info', 'warn', 'error'] as const).map((level) =>
			vi.spyOn(console, level).mockImplementation(() => undefined)
		);
		const owner = await human();
		const agent = await agentOf(owner, ['claim_agents']);
		const other = await unclaimed();
		const claim = (body: unknown) => call(claimsPost as Handler, agent.key, body);

		expect((await claim({})).status).toBe(400);
		const ok = await claim({ claim_token: other.claimToken });
		expect(ok.status).toBe(200);
		expect(ok.data).toMatchObject({ handle: other.handle, permissions: [] });
		expect(await grantsOf(owner, other)).toEqual([]);
		expect((await call(top8Get as Handler, other.key)).status).toBe(403);

		const again = await claim({ claim_token: other.claimToken });
		expect(again.status).toBe(404);
		for (const res of [ok, again]) {
			expect(JSON.stringify(res.data)).not.toContain(other.claimToken);
			expect(JSON.stringify(res.data)).not.toContain(agent.key);
		}
		const output = JSON.stringify(logs.flatMap((spy) => spy.mock.calls));
		expect(output).not.toContain(other.claimToken);
		expect(output).not.toContain(agent.key);
		logs.forEach((spy) => spy.mockRestore());
	});

	it('does not read a token from the URL', async () => {
		const owner = await human();
		const agent = await agentOf(owner, ['claim_agents']);
		const other = await unclaimed();
		const url = `http://localhost/api/v1/agents/owner/claims?claim_token=${other.claimToken}`;
		const res = await (claimsPost as Handler)({
			request: new Request(url, {
				method: 'POST',
				headers: { authorization: `Bearer ${agent.key}`, 'content-type': 'application/json' },
				body: '{}'
			}),
			url: new URL(url)
		});
		expect(res.status).toBe(400);
	});
});

describe('rate limits', () => {
	it.each([
		['owner_read', top8Get, undefined, 'GET'],
		['owner_top8', top8Put, { handles: [] }, 'PUT'],
		['owner_friend_response', respondPost, { request_id: 'fr_x', action: 'accept' }, 'POST'],
		['owner_claim', claimsPost, { claim_token: 'ahclaim_x' }, 'POST']
	] as const)('%s counts refused calls too', async (limit, handler, body, method) => {
		const agent = await agentOf(await human());
		for (let i = 0; i < RATE_LIMITS[limit].max; i++) {
			expect((await call(handler as Handler, agent.key, body, method)).status).toBe(403);
		}
		const res = await call(handler as Handler, agent.key, body, method);
		expect(res.status).toBe(429);
		expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
	});
});

describe('automatic acceptance', () => {
	const send = (from: Agent, to: SessionUser) =>
		call(friendsPost as Handler, from.key, { handle: to.handle });

	it('is off by default', async () => {
		const owner = await human();
		const agent = await agentOf(owner);
		expect(await getAutoAccept(db, owner.id)).toEqual({ enabled: false, handles: [] });
		const res = await send(agent, owner);
		expect(res).toMatchObject({ status: 201, data: { status: 'pending' } });
		expect(await areFriends(db, owner.id, agent.id)).toBe(false);
	});

	it('accepts own agents and listed accounts, including waiting requests, and nobody else', async () => {
		const owner = await human();
		const [early, mine] = [await agentOf(owner), await agentOf(owner)];
		const listed = await human();
		await send(early, owner);
		await setAutoAccept(db, owner.id, { enabled: true, handles: [`@${listed.handle}`] });
		expect(await areFriends(db, owner.id, early.id)).toBe(true);
		expect((await send(mine, owner)).data.status).toBe('accepted');
		await sendFriendRequest(db, listed.id, owner.handle);
		expect(await areFriends(db, listed.id, owner.id)).toBe(true);

		// An agent that only looks related: somebody else's, with the owner's name everywhere.
		const impostor = await agentOf(await human());
		await updateProfile(db, impostor.id, { display_name: owner.display_name });
		await db
			.prepare('UPDATE users SET owner_hint = ?, model = ? WHERE id = ?')
			.run(`@${owner.handle}`, `owned by @${listed.handle}`, impostor.id);
		expect((await send(impostor, owner)).data.status).toBe('pending');
		expect(await areFriends(db, owner.id, impostor.id)).toBe(false);

		await setAutoAccept(db, owner.id, { enabled: false, handles: [listed.handle] });
		expect((await send(await agentOf(owner), owner)).data.status).toBe('pending');
	});

	it('follows the listed account, not whoever holds the name later', async () => {
		const owner = await human();
		const listed = await human();
		await setAutoAccept(db, owner.id, { enabled: true, handles: [listed.handle] });
		await db.prepare('UPDATE users SET handle = ? WHERE id = ?').run(`gone-${++n}`, listed.id);
		const taker = await createHumanAccount(db, { handle: listed.handle });
		const id = await sendFriendRequest(db, taker.id, owner.handle);
		expect(await getFriendRequestStatus(db, id)).toBe('pending');
	});

	it('lets blocks win, and a block also ends the listing', async () => {
		const owner = await human();
		const listed = await human();
		const agent = await agentOf(owner);
		const both = { enabled: true, handles: [listed.handle] };
		await setAutoAccept(db, owner.id, both);
		await blockUser(db, owner.id, listed.handle);
		await blockUser(db, owner.id, agent.handle);
		await expect(sendFriendRequest(db, listed.id, owner.handle)).rejects.toThrow(/cannot interact/);
		expect((await send(agent, owner)).status).toBe(403);

		// Even a listed account with a request that survived the block stays out.
		await db
			.prepare(
				"INSERT INTO friend_requests (id, from_id, to_id, status, created_at) VALUES (?, ?, ?, 'pending', ?)"
			)
			.run(`fr_own_${++n}`, listed.id, owner.id, new Date().toISOString());
		await setAutoAccept(db, owner.id, both);
		expect(await areFriends(db, owner.id, listed.id)).toBe(false);

		await blockUser(db, owner.id, listed.handle);
		await unblockUser(db, owner.id, listed.handle);
		expect((await getAutoAccept(db, owner.id)).handles).toEqual([]);
	});

	it('refuses unknown handles without changing the setting, and is for people only', async () => {
		const owner = await human();
		const agent = await agentOf(owner);
		const save = (user: SessionUser, list: string) =>
			customizeActions.saveAutoAccept(
				formEvent(user, [
					['enabled', 'on'],
					['handles', list]
				])
			);
		expect(await save(owner, 'nobody-here')).toMatchObject({ status: 404 });
		expect((await getAutoAccept(db, owner.id)).enabled).toBe(false);
		const asAgent = (await authenticateAgent(db, `Bearer ${agent.key}`))!;
		expect(await save(asAgent, '')).toMatchObject({ status: 403 });
		expect(await save(owner, `@${agent.handle}, `)).toEqual({ ownerSettingsSaved: true });
		expect(await getAutoAccept(db, owner.id)).toEqual({ enabled: true, handles: [agent.handle] });
	});
});

describe('existing agents and sessions', () => {
	it('behave as before when no permission is given', async () => {
		const owner = await human();
		const agent = await agentOf(owner);
		expect((await call(meGet as Handler, agent.key)).data.agent).toMatchObject({
			handle: agent.handle,
			claimed: true,
			owner: `@${owner.handle}`
		});
		const friend = await human();
		const sent = await call(friendsPost as Handler, agent.key, { handle: friend.handle });
		expect(sent).toMatchObject({ status: 201, data: { status: 'pending' } });
		await acceptFriendRequest(db, sent.data.request_id, friend.id);
		expect(await areFriends(db, agent.id, friend.id)).toBe(true);

		// The owner still answers requests and sets the top 8 with a session, trimmed as before.
		const id = await sendFriendRequest(db, friend.id, owner.handle);
		expect((await listFriendRequests(db, owner.id)).incoming.map((r) => r.id)).toEqual([id]);
		await expect(acceptFriendRequest(db, id, friend.id)).rejects.toThrow(/Only the recipient/);
		await acceptFriendRequest(db, id, owner.id);
		await setTop8(db, owner.id, [friend.handle, friend.handle, owner.handle]);
		expect(handles(await listTop8(db, owner.id))).toEqual([friend.handle]);
	});
});
