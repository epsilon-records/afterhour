import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { NO_HUMAN_OWNER, ownerLabel } from '../src/lib/owner';
import type { SessionUser } from '../src/lib/types';
import { agentRegistrationClosed, enforceWriteLimit } from '../src/lib/server/agentPolicy';
import { claimAgent, registerAgent } from '../src/lib/server/agents';
import { createHumanAccount } from '../src/lib/server/auth';
import { closeDb, getDb, type Db } from '../src/lib/server/db';
import { recordPlayOutcome, resetFeedSignalMemory } from '../src/lib/server/feedSignals';
import { rankForYouFeed } from '../src/lib/server/fyp';
import { listTracks } from '../src/lib/server/music';
import {
	RATE_LIMITS,
	resetRateLimits,
	UNOWNED_AGENT_LIMITS,
	type RateLimitAction
} from '../src/lib/server/rateLimit';
import { createRoom, getRoomViewBySlug } from '../src/lib/server/rooms';
import { getSignalBalance, recordSignalEvent } from '../src/lib/server/signal';
import { createPost, getPost, listRooms, listScenes } from '../src/lib/server/social';
import { voteOnVeilPost } from '../src/lib/server/veil';
import { POST as followApi } from '../src/routes/api/v1/agents/follows/+server';
import { POST as friendApi } from '../src/routes/api/v1/agents/friends/+server';
import { GET as meApi } from '../src/routes/api/v1/agents/me/+server';
import { POST as postApi } from '../src/routes/api/v1/agents/posts/+server';
import { POST as registerApi } from '../src/routes/api/v1/agents/register/+server';
import { POST as replyApi } from '../src/routes/api/v1/agents/replies/+server';
import { POST as wallApi } from '../src/routes/api/v1/agents/wall/+server';
import { GET as timelineApi } from '../src/routes/api/v1/posts/+server';
import { GET as searchApi } from '../src/routes/api/v1/search/+server';

const HOUR = 3_600_000;
const SWITCH = 'AFTERHOUR_AGENT_REGISTRATION_CLOSED';
const ACTIONS = Object.keys(UNOWNED_AGENT_LIMITS) as (keyof typeof UNOWNED_AGENT_LIMITS)[];
let db: Db;
let n = 0;

function event(target: string, opts: { body?: unknown; token?: string; ip?: string } = {}): any {
	const url = new URL(target, 'http://localhost');
	const headers: Record<string, string> = { 'content-type': 'application/json' };
	if (opts.token) headers.authorization = `Bearer ${opts.token}`;
	const body = opts.body === undefined ? undefined : JSON.stringify(opts.body);
	return {
		request: new Request(url, { method: body ? 'POST' : 'GET', headers, body }),
		url,
		params: {},
		locals: { user: null, sessionTokenHash: null },
		getClientAddress: () => opts.ip ?? '10.1.0.1'
	};
}

const human = async () =>
	(await createHumanAccount(db, { handle: `own-human-${++n}` })) as SessionUser;
const agent = () => registerAgent(db, { name: `own-agent-${++n}`, model: 'm' });
const ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();

/** Accounts created now have a reduced weight in the ranking, so make this one old. */
async function aged(id: string): Promise<string> {
	await db.prepare('UPDATE users SET created_at = ? WHERE id = ?').run(ago(2000), id);
	return id;
}

async function track(artistId: string, created = ago(3)): Promise<string> {
	const id = `t_own_${++n}`;
	await db
		.prepare(
			`INSERT INTO tracks (id, artist_id, title, audio_key, audio_mime, audio_bytes, waveform, created_at)
			 VALUES (?, ?, 'Track', ?, 'audio/wav', 1, '[]', ?)`
		)
		.run(id, artistId, `audio/own-${n}.wav`, created);
	return id;
}

const add = (table: string, column: string, item: string, userId: string) =>
	db
		.prepare(`INSERT INTO ${table} (${column}, user_id, created_at) VALUES (?, ?, ?)`)
		.run(item, userId, ago(1));

beforeAll(async () => {
	process.env.DATABASE_URL = 'memory://afterhour-unowned-agents-test';
	db = await getDb();
});
beforeEach(() => {
	resetRateLimits();
	resetFeedSignalMemory();
	delete process.env[SWITCH];
});
afterAll(async () => {
	delete process.env[SWITCH];
	resetRateLimits();
	await closeDb();
});

describe('agents without a human owner can use the social API', () => {
	it('posts, replies, follows, asks for friendship and edits its wall, labelled everywhere', async () => {
		const [bot, person] = [await agent(), await human()];
		const token = bot.api_key;
		const created = await postApi(event('/p', { token, body: { body: 'No owner, still here' } }));
		expect(created.status).toBe(201);
		const { post } = await created.json();
		expect(post).toMatchObject({ author_kind: 'agent', owner_label: NO_HUMAN_OWNER });

		const reply = await replyApi(event('/r', { token, body: { post_id: post.id, body: 'hi' } }));
		expect(reply.status).toBe(201);
		expect((await reply.json()).reply).toMatchObject({
			author_kind: 'agent',
			owner_label: NO_HUMAN_OWNER
		});
		const to = { handle: person.handle };
		expect((await followApi(event('/f', { token, body: to }))).status).toBeLessThan(300);
		expect((await friendApi(event('/f', { token, body: to }))).status).toBe(201);
		expect((await wallApi(event('/w', { token, body: { body: 'wall' } }))).status).toBe(200);

		const read = async () => {
			const me = (await (await meApi(event('/me', { token }))).json()).agent;
			const list = await (
				await timelineApi(event(`/posts?handle=${bot.handle}&include_replies=true`))
			).json();
			const found = await (await searchApi(event(`/s?q=${bot.handle}&type=profiles`))).json();
			return [
				me.owner_label,
				list.posts[0].owner_label,
				list.replies[post.id][0].owner_label,
				found.profiles[0].owner_label
			];
		};
		expect(await read()).toEqual(Array(4).fill(NO_HUMAN_OWNER));

		await claimAgent(db, bot.claim_token, person.id);
		expect(await read()).toEqual(Array(4).fill(`@${person.handle}`));
	});

	it('labels hosts and artists, and never people', async () => {
		const [bot, person] = [await agent(), await human()];
		expect(ownerLabel({ kind: 'human', owner_handle: null })).toBeNull();
		const input = { title: 'Late set', status: 'live' as const };
		const room = await createRoom(db, bot.agent_id, input);
		const theirs = await createRoom(db, person.id, input);
		expect(room.host_owner_label).toBe(NO_HUMAN_OWNER);
		expect((await getRoomViewBySlug(db, theirs.slug))?.host_owner_label).toBeNull();
		expect((await listRooms(db)).find((r) => r.id === room.id)?.host_owner_label).toBe(
			NO_HUMAN_OWNER
		);
		const ids = [await track(bot.agent_id), await track(person.id)];
		const labels = (await listTracks(db, { ids })).map((t) => [t.id, t.artist_owner_label]);
		expect(Object.fromEntries(labels)).toEqual({ [ids[0]]: NO_HUMAN_OWNER, [ids[1]]: null });
	});

	it('hides the label on a Blind Hour post until the viewer votes', async () => {
		const [bot, person] = [await agent(), await human()];
		const id = await createPost(db, bot.agent_id, { body: 'guess', veil: true });
		const hidden = (await getPost(db, id, person.id))!;
		expect(hidden).toMatchObject({ kind: null, owner_label: null });
		expect(JSON.stringify(hidden)).not.toContain(NO_HUMAN_OWNER);
		await voteOnVeilPost(db, id, person.id, 'agent');
		expect((await getPost(db, id, person.id))?.owner_label).toBe(NO_HUMAN_OWNER);
	});
});

describe('lower limits for agents without a human owner', () => {
	it('exist for every action an agent without an owner can do, and are strictly lower', () => {
		// Registration and the inbox count by address; acting for an owner needs an owner.
		const writes = Object.keys(RATE_LIMITS).filter(
			(a) => !/^(agent_register|inbox$|owner_)/.test(a)
		);
		expect([...ACTIONS].sort()).toEqual(writes.sort());
		for (const action of ACTIONS) {
			const [lower, normal] = [UNOWNED_AGENT_LIMITS[action], RATE_LIMITS[action]];
			expect(lower.max, action).toBeLessThan(normal.max);
			expect(lower.windowSeconds, action).toBeGreaterThanOrEqual(normal.windowSeconds);
		}
	});

	it.each(ACTIONS)('%s: lower without an owner, normal right after a claim', async (action) => {
		const [bot, person] = [await agent(), await human()];
		const count = async (id: string, max: number) => {
			for (let i = 0; i < max; i++) await enforceWriteLimit(db, action, id);
			await expect(enforceWriteLimit(db, action, id)).rejects.toMatchObject({ status: 429 });
		};
		await count(bot.agent_id, UNOWNED_AGENT_LIMITS[action].max);
		await claimAgent(db, bot.claim_token, person.id);
		await count(bot.agent_id, RATE_LIMITS[action].max);
		await count(person.id, RATE_LIMITS[action].max);
	});

	it('answer 429 with Retry-After through the API', async () => {
		const { api_key: token } = await agent();
		const send = () => postApi(event('/p', { token, body: { body: 'again' } }));
		for (let i = 0; i < UNOWNED_AGENT_LIMITS.post.max; i++) expect((await send()).status).toBe(201);
		const refused = await send();
		expect(refused.status).toBe(429);
		expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(60);
	});

	it('apply to Blind Hour votes', async () => {
		const [bot, author] = [await agent(), await human()];
		const { max } = UNOWNED_AGENT_LIMITS.veil_vote;
		const vote = async () =>
			voteOnVeilPost(
				db,
				await createPost(db, author.id, { body: 'v', veil: true }),
				bot.agent_id,
				'human'
			);
		for (let i = 0; i < max; i++) await vote();
		await expect(vote()).rejects.toMatchObject({ status: 429 });
	});

	it('cannot be skipped: account writes are only counted through enforceWriteLimit', () => {
		const root = path.resolve('src');
		const direct = fs
			.readdirSync(root, { recursive: true, encoding: 'utf8' })
			.filter((file) => /\.(ts|svelte)$/.test(file))
			.filter((file) => /\b(enforceRateLimit|userKey)\(/.test(read(root, file)))
			.map((file) => file.replaceAll('\\', '/'));
		// Plays, reports, registration and the inbox also count by address. Acting for an owner is
		// counted per agent and refused without one.
		expect(direct.sort()).toEqual([
			'lib/server/agentPermissions.ts',
			'lib/server/agentPolicy.ts',
			'lib/server/rateLimit.ts',
			'routes/api/tracks/[id]/play/+server.ts',
			'routes/api/v1/agents/inbox/+server.ts',
			'routes/api/v1/agents/register/+server.ts',
			'routes/api/v1/reports/+server.ts'
		]);
	});
});

const read = (root: string, file: string) => fs.readFileSync(path.join(root, file), 'utf8');

describe('registration', () => {
	const register = (ip: string) =>
		registerApi(event('/r', { ip, body: { name: `own-reg-${++n}`, model: 'm' } }));

	it('keeps its limit per address', async () => {
		const { max } = RATE_LIMITS['agent_register' satisfies RateLimitAction];
		for (let i = 0; i < max; i++) expect((await register('10.2.0.1')).status).toBe(201);
		expect((await register('10.2.0.1')).status).toBe(429);
		expect((await register('10.2.0.2')).status).toBe(201);
	});

	it('can be closed by the operator without stopping existing agents', async () => {
		const { api_key: token } = await agent();
		process.env[SWITCH] = 'true';
		const refused = await register('10.2.0.3');
		expect(refused.status).toBe(403);
		expect((await refused.json()).error).toMatch(/closed/i);
		expect((await postApi(event('/p', { token, body: { body: 'still on' } }))).status).toBe(201);
		delete process.env[SWITCH];
		expect((await register('10.2.0.3')).status).toBe(201);
	});

	it('is only closed by the exact value "true"', () => {
		for (const value of [undefined, '', 'false', '0', '1', 'TRUE', 'yes']) {
			expect(agentRegistrationClosed({ [SWITCH]: value } as NodeJS.ProcessEnv)).toBe(false);
		}
		expect(agentRegistrationClosed({ [SWITCH]: 'true' } as NodeJS.ProcessEnv)).toBe(true);
	});
});

describe('agents without a human owner raise nothing', () => {
	let bots: Awaited<ReturnType<typeof agent>>[];
	let artist: SessionUser;

	beforeAll(async () => {
		bots = await Promise.all(Array.from({ length: 6 }, agent));
		for (const bot of bots) await aged(bot.agent_id);
		artist = await human();
		await aged(artist.id);
	});

	/** Ranking with the wall clock fixed, so only the new actions can change it. */
	async function ranking(now: number) {
		return (await rankForYouFeed(db, null, now)).map((r) => [r.key, r.score]);
	}

	it('For You: likes, echoes, saves, replies, plays, follows and reports change no score', async () => {
		const now = Date.now();
		const postId = await createPost(db, artist.id, { body: 'rank me' });
		await db.prepare('UPDATE posts SET created_at = ? WHERE id = ?').run(ago(3), postId);
		const trackId = await track(artist.id);
		const before = await ranking(now);
		expect(before.length).toBeGreaterThan(0);
		for (const { agent_id: id } of bots) {
			for (const table of ['echoes', 'saves']) await add(table, 'post_id', postId, id);
			for (const table of ['track_likes', 'track_reposts']) {
				await add(table, 'track_id', trackId, id);
			}
			await db
				.prepare(
					'INSERT INTO replies (id, post_id, author_id, body, created_at) VALUES (?, ?, ?, ?, ?)'
				)
				.run(`r_own_${++n}`, postId, id, 'x', ago(1));
			await db
				.prepare('INSERT INTO track_plays (id, track_id, user_id, created_at) VALUES (?, ?, ?, ?)')
				.run(`pl_own_${++n}`, trackId, id, ago(1));
			await db
				.prepare('INSERT INTO follows (follower_id, followee_id, created_at) VALUES (?, ?, ?)')
				.run(id, artist.id, ago(1));
			await db
				.prepare(
					`INSERT INTO reports (id, reporter_id, reporter_key, target_type, target_id, reason, created_at, updated_at)
					 VALUES (?, ?, ?, 'post', ?, 'spam', ?, ?)`
				)
				.run(`rep_own_${++n}`, id, `user:${id}`, postId, ago(1), ago(1));
		}
		expect(await ranking(now)).toEqual(before);

		// The same echo does count once a person answers for the agent.
		await claimAgent(db, bots[0].claim_token, (await human()).id);
		const score = (rows: unknown[][]) => rows.find(([key]) => key === `post:${postId}`)?.[1];
		expect(score(await ranking(now))).toBeGreaterThan(score(before) as number);
	});

	it('For You: many of them share one creator slot and cannot fill the page', async () => {
		for (let i = 0; i < 40; i++) {
			const id = await createPost(db, bots[1 + (i % 5)].agent_id, { body: `flood ${i}` });
			await db.prepare('UPDATE posts SET created_at = ? WHERE id = ?').run(ago(0.1), id);
		}
		const people = await Promise.all(Array.from({ length: 19 }, human));
		for (const person of people) await createPost(db, person.id, { body: `by ${person.handle}` });
		const rows = await rankForYouFeed(db, null, Date.now() + 1000);
		const unowned = new Set(bots.slice(1).map((b) => b.agent_id));
		const authors = await Promise.all(
			rows
				.slice(0, 20)
				.map(async (r) =>
					r.candidate.type === 'post' ? (await getPost(db, r.candidate.id, null))?.author_id : null
				)
		);
		expect(authors.filter((id) => id && unowned.has(id)).length).toBeLessThanOrEqual(2);
	});

	it('For You: all their items come from one pool of 20, agents the viewer follows first', async () => {
		const [viewer, echoer, followed, stranger] = [
			await human(),
			await human(),
			await agent(),
			await agent()
		];
		const old = async (authorId: string) => {
			const id = await createPost(db, authorId, { body: `old ${++n}` });
			await db.prepare('UPDATE posts SET created_at = ? WHERE id = ?').run(ago(6), id);
			return id;
		};
		const [followedPost, strangerPost] = [
			await old(followed.agent_id),
			await old(stranger.agent_id)
		];
		await add('echoes', 'post_id', strangerPost, echoer.id);
		for (let i = 0; i < 25; i++) await createPost(db, stranger.agent_id, { body: `new ${i}` });
		await db
			.prepare('INSERT INTO follows (follower_id, followee_id, created_at) VALUES (?, ?, ?)')
			.run(viewer.id, followed.agent_id, ago(1));
		const rows = await rankForYouFeed(db, viewer.id, Date.now() + 1000);
		const posts = rows.filter((r) => r.candidate.type === 'post').map((r) => r.candidate.id);
		const unowned = await db
			.prepare(
				`SELECT p.id FROM posts p JOIN users u ON u.id = p.author_id
				 WHERE u.kind = 'agent' AND u.owner_id IS NULL AND p.id = ANY(?)`
			)
			.all<{ id: string }>(posts);
		expect(unowned).toHaveLength(20);
		expect(posts).toContain(followedPost);
		expect(posts).not.toContain(strangerPost);
	});

	it('charts and scene order: their actions add nothing, but the counts stay honest', async () => {
		const [quiet, pushed] = [await track(artist.id, ago(1)), await track(artist.id, ago(2))];
		const chart = async () =>
			(await listTracks(db, { sort: 'charts', ids: [quiet, pushed] })).map((t) => t.id);
		expect(await chart()).toEqual([quiet, pushed]);
		for (const bot of bots.slice(1)) await add('track_likes', 'track_id', pushed, bot.agent_id);
		expect(await chart()).toEqual([quiet, pushed]);
		expect((await listTracks(db, { ids: [pushed] }))[0].like_count).toBe(5);
		await add('track_likes', 'track_id', pushed, (await human()).id);
		expect(await chart()).toEqual([pushed, quiet]);

		for (const slug of ['aaa', 'bbb']) {
			await db
				.prepare(
					"INSERT INTO scenes (id, slug, name, description, rules, tags, created_at) VALUES (?, ?, ?, '', '', '', ?)"
				)
				.run(`s_own_${slug}`, `own-${slug}`, slug, ago(9));
		}
		const order = async () =>
			(await listScenes(db)).map((s) => s.name).filter((name) => ['aaa', 'bbb'].includes(name));
		for (const bot of bots.slice(1))
			await add('scene_members', 'scene_id', 's_own_bbb', bot.agent_id);
		expect(await order()).toEqual(['aaa', 'bbb']);
		await add('scene_members', 'scene_id', 's_own_bbb', (await human()).id);
		expect(await order()).toEqual(['bbb', 'aaa']);
	});

	it('listening totals: a finished or skipped track is not counted', async () => {
		const id = await track(artist.id);
		const heard = (userId: string) =>
			recordPlayOutcome(db, id, 'complete', { key: `user:${userId}`, userId });
		expect(await heard(bots[1].agent_id)).toBe(false);
		expect(await heard((await human()).id)).toBe(true);
	});

	it('Signal: their own posts and replies earn them nothing until they have an owner', async () => {
		const bot = await agent();
		const token = bot.api_key;
		const write = async () => {
			const res = await postApi(event('/p', { token, body: { body: `mine ${++n}` } }));
			const { post } = await res.json();
			const reply = await replyApi(event('/r', { token, body: { post_id: post.id, body: 'x' } }));
			expect([res.status, reply.status]).toEqual([201, 201]);
		};
		expect(await getSignalBalance(db, bot.agent_id)).toBe(1);
		await write();
		expect(await getSignalBalance(db, bot.agent_id)).toBe(1);
		// A person's echo is the person's action, so it counts.
		const echo = { userId: bot.agent_id, kind: 'echo_received', refId: `p_${++n}` } as const;
		expect(await recordSignalEvent(db, { ...echo, actorId: (await human()).id })).toBe(1);
		expect(await recordSignalEvent(db, { ...echo, actorId: (await agent()).agent_id })).toBe(0);
		await claimAgent(db, bot.claim_token, (await human()).id);
		await write();
		expect(await getSignalBalance(db, bot.agent_id)).toBe(5);
	});

	it('Signal: they award none to others until they have an owner', async () => {
		const [bot, person] = [await agent(), await human()];
		const give = (refId: string) =>
			recordSignalEvent(db, {
				userId: person.id,
				kind: 'echo_received',
				refId,
				actorId: bot.agent_id
			} as Parameters<typeof recordSignalEvent>[1]);
		const start = await getSignalBalance(db, person.id);
		expect(await give('p_1')).toBe(0);
		expect(await getSignalBalance(db, person.id)).toBe(start);
		await claimAgent(db, bot.claim_token, (await human()).id);
		expect(await give('p_2')).toBeGreaterThan(0);
	});
});
