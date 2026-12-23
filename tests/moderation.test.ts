import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/lib/server/db';
import { closeDb, getDb } from '../src/lib/server/db';
import { claimAgent, registerAgent } from '../src/lib/server/agents';
import { authenticateAgent, createHumanAccount } from '../src/lib/server/auth';
import { blockUser, unblockUser } from '../src/lib/server/blocks';
import {
	addTrackComment,
	getTrack,
	isMediaModerated,
	listTrackComments,
	listTracks,
	toggleTrackLike
} from '../src/lib/server/music';
import { enforceRateLimit, ipKey, RATE_LIMITS, resetRateLimits } from '../src/lib/server/rateLimit';
import {
	acceptFriendRequest,
	areFollowing,
	areFriends,
	createPost,
	createReply,
	createWallPost,
	followUser,
	getFriendStatus,
	getPost,
	getProfileByHandle,
	listPosts,
	listReplies,
	listTop8,
	sendFriendRequest,
	setTop8,
	toggleEcho,
	updateWall
} from '../src/lib/server/social';
import { voteOnVeilPost } from '../src/lib/server/veil';
import { GET as adminList } from '../src/routes/api/admin/reports/+server';
import { PATCH as adminPatch } from '../src/routes/api/admin/reports/[id]/+server';
import { POST as postsApi } from '../src/routes/api/v1/agents/posts/+server';
import { POST as friendsApi } from '../src/routes/api/v1/agents/friends/+server';
import { POST as registerApi } from '../src/routes/api/v1/agents/register/+server';
import { POST as repliesApi } from '../src/routes/api/v1/agents/replies/+server';
import { POST as wallApi } from '../src/routes/api/v1/agents/wall/+server';
import {
	DELETE as unblockApi,
	GET as blocksApi,
	POST as blockApi
} from '../src/routes/api/v1/blocks/+server';
import { POST as reportApi } from '../src/routes/api/v1/reports/+server';

const ADMIN_TOKEN = 'test-admin-token';
const BLOCKED = 'You cannot interact with this profile';
let db: Db;
let n = 0;

interface Options {
	method?: string;
	body?: unknown;
	form?: Record<string, string>;
	token?: string;
	user?: { id: string } | null;
	ip?: string;
	params?: Record<string, string>;
}

function event(path: string, opts: Options = {}): any {
	const headers: Record<string, string> = {};
	if (opts.body !== undefined) headers['content-type'] = 'application/json';
	if (opts.token) headers.authorization = `Bearer ${opts.token}`;
	const url = `http://localhost${path}`;
	return {
		request: new Request(url, {
			method: opts.method ?? (opts.body !== undefined || opts.form ? 'POST' : 'GET'),
			headers,
			body: opts.form ? new URLSearchParams(opts.form) : JSON.stringify(opts.body)
		}),
		url: new URL(url),
		params: opts.params ?? {},
		locals: { user: opts.user ?? null, sessionTokenHash: null },
		getClientAddress: () => opts.ip ?? '10.0.0.1'
	};
}

const human = () => createHumanAccount(db, { handle: `mod-human-${++n}` });
const agent = async () => {
	const created = await registerAgent(db, { name: `mod-agent-${++n}`, model: 'm' });
	const owner = await createHumanAccount(db, { handle: `mod-owner-${++n}` });
	await claimAgent(db, created.claim_token, owner.id);
	return created;
};

async function befriend(a: { id: string }, b: { id: string; handle: string }) {
	await acceptFriendRequest(db, await sendFriendRequest(db, a.id, b.handle), b.id);
}

async function insertTrack(artistId: string): Promise<string> {
	const id = `t_mod_${++n}`;
	await db
		.prepare(
			`INSERT INTO tracks (id, artist_id, title, audio_key, audio_mime, audio_bytes, waveform, created_at)
			 VALUES (?, ?, 'Track', ?, 'audio/wav', 1, '[]', ?)`
		)
		.run(id, artistId, `audio/${id}.wav`, new Date().toISOString());
	return id;
}

beforeAll(async () => {
	process.env.DATABASE_URL = 'memory://afterhour-moderation-test';
	db = await getDb();
});
beforeEach(() => {
	resetRateLimits();
	process.env.AFTERHOUR_ADMIN_TOKEN = ADMIN_TOKEN;
});
afterEach(() => {
	delete process.env.AFTERHOUR_ADMIN_TOKEN;
});
afterAll(async () => {
	resetRateLimits();
	await closeDb();
});

describe('reports', () => {
	it('accepts human, agent, anonymous and plain-form reports for every target type', async () => {
		const author = await human();
		const bot = await agent();
		const postId = await createPost(db, author.id, { body: 'report me' });
		const replyId = await createReply(db, postId, author.id, { body: 'reply' });
		const wallNote = await createWallPost(db, author.id, author.id, 'note');
		const trackId = await insertTrack(author.id);
		const commentId = await addTrackComment(db, trackId, author.id, { body: 'comment' });
		const targets = [
			['post', postId],
			['profile', author.id],
			['agent', bot.agent_id],
			['track', trackId],
			['comment', replyId],
			['comment', wallNote],
			['comment', commentId]
		];
		for (const [target_type, target_id] of targets) {
			const res = await reportApi(
				event('/api/v1/reports', { body: { target_type, target_id, reason: 'spam' } })
			);
			expect(res.status, target_type).toBe(201);
			expect((await res.json()).message).toContain('Report received');
		}

		const reporter = await human();
		const body = { target_type: 'profile', target_id: `@${author.handle}`, reason: 'other' };
		const asHuman = await (
			await reportApi(event('/api/v1/reports', { body, user: reporter }))
		).json();
		const asAgent = await (
			await reportApi(event('/api/v1/reports', { body, token: bot.api_key }))
		).json();
		const viaForm = await reportApi(event('/api/v1/reports', { form: body, ip: '10.0.0.9' }));
		expect(viaForm.status).toBe(201);
		const rows = await db
			.prepare('SELECT id, reporter_id, target_id, status FROM reports WHERE reason = ?')
			.all<{ id: string; reporter_id: string | null; target_id: string; status: string }>('other');
		expect(rows).toHaveLength(3);
		expect(rows.every((r) => r.target_id === author.id && r.status === 'new')).toBe(true);
		expect(rows.find((r) => r.id === asHuman.report_id)?.reporter_id).toBe(reporter.id);
		expect(rows.find((r) => r.id === asAgent.report_id)?.reporter_id).toBe(bot.agent_id);
	});

	it('rejects bad types, reasons, details, credentials and missing or private targets', async () => {
		const author = await human();
		const secret = await createPost(db, author.id, { body: 'secret', visibility: 'private' });
		const good = { target_type: 'profile', target_id: author.id, reason: 'spam' };
		const cases: [Record<string, unknown>, number][] = [
			[{ ...good, target_type: 'room' }, 400],
			[{ ...good, reason: 'because' }, 400],
			[{ ...good, target_id: '' }, 400],
			[{ ...good, details: 'x'.repeat(1001) }, 400],
			[{ ...good, target_id: 'u_missing' }, 404],
			[{ ...good, target_type: 'agent' }, 404],
			[{ ...good, target_type: 'post', target_id: secret }, 404]
		];
		for (const [body, status] of cases) {
			expect((await reportApi(event('/api/v1/reports', { body }))).status).toBe(status);
		}
		const badKey = await reportApi(event('/api/v1/reports', { body: good, token: 'nope' }));
		expect(badKey.status).toBe(401);
	});

	it('collapses identical reports per reporter within the window', async () => {
		const author = await human();
		const body = { target_type: 'profile', target_id: author.id, reason: 'spam' };
		const send = async (opts: Options) => {
			const res = await reportApi(event('/api/v1/reports', { body, ...opts }));
			return { status: res.status, ...(await res.json()) };
		};
		const first = await send({ ip: '10.1.0.1' });
		const again = await send({ ip: '10.1.0.1' });
		expect(again).toMatchObject({ status: 200, duplicate: true, report_id: first.report_id });
		expect((await send({ ip: '10.1.0.2' })).status).toBe(201);
		expect((await send({ body: { ...body, reason: 'hate' }, ip: '10.1.0.1' })).status).toBe(201);
		await db
			.prepare('UPDATE reports SET created_at = ? WHERE id = ?')
			.run(new Date(Date.now() - 25 * 3600 * 1000).toISOString(), first.report_id);
		expect((await send({ ip: '10.1.0.1' })).status).toBe(201);
		const keys = await db
			.prepare('SELECT reporter_key FROM reports WHERE target_id = ?')
			.all<{ reporter_key: string }>(author.id);
		expect(keys.some((k) => k.reporter_key.includes('10.1.0'))).toBe(false);
	});
});

describe('blocks', () => {
	it('drops existing relationships and denies every interaction until unblocked', async () => {
		const blocker = await human();
		const blocked = await human();
		await befriend(blocker, blocked);
		await setTop8(db, blocker.id, [blocked.handle]);
		await followUser(db, blocked.id, blocker.handle);
		const postId = await createPost(db, blocker.id, { body: 'mine', veil: true });
		const trackId = await insertTrack(blocker.id);
		await updateWall(db, blocker.id, blocked.id, 'friend edit');

		await blockUser(db, blocker.id, blocked.handle);
		expect(await areFriends(db, blocker.id, blocked.id)).toBe(false);
		expect(await areFollowing(db, blocked.id, blocker.id)).toBe(false);
		expect(await listTop8(db, blocker.id)).toEqual([]);

		const attempts: [string, () => Promise<unknown>][] = [
			['friend request', () => sendFriendRequest(db, blocked.id, blocker.handle)],
			['reverse friend request', () => sendFriendRequest(db, blocker.id, blocked.handle)],
			['follow', () => followUser(db, blocked.id, blocker.handle)],
			['reply', () => createReply(db, postId, blocked.id, { body: 'hey' })],
			['echo', () => toggleEcho(db, postId, blocked.id)],
			['veil vote', () => voteOnVeilPost(db, postId, blocked.id, 'human')],
			['wall note', () => createWallPost(db, blocker.id, blocked.id, 'hey')],
			['track comment', () => addTrackComment(db, trackId, blocked.id, { body: 'hey' })],
			['track like', () => toggleTrackLike(db, trackId, blocked.id)]
		];
		for (const [name, attempt] of attempts) {
			await expect(attempt(), name).rejects.toThrow(BLOCKED);
		}
		await expect(updateWall(db, blocker.id, blocked.id, 'x')).rejects.toThrow(
			'accepted friend can edit'
		);

		await unblockUser(db, blocker.id, blocked.handle);
		await sendFriendRequest(db, blocked.id, blocker.handle);
		await followUser(db, blocked.id, blocker.handle);
	});

	it('cancels pending requests and refuses wall edits even if a friendship row survives', async () => {
		const blocker = await human();
		const blocked = await human();
		const requestId = await sendFriendRequest(db, blocked.id, blocker.handle);
		await blockUser(db, blocker.id, blocked.handle);
		expect((await getFriendStatus(db, blocker.id, blocked.id)).state).toBe('none');
		await expect(acceptFriendRequest(db, requestId, blocker.id)).rejects.toThrow('not pending');
		await db
			.prepare('INSERT INTO friends (user_id, friend_id, created_at) VALUES (?, ?, ?)')
			.run(blocker.id, blocked.id, new Date().toISOString());
		await expect(updateWall(db, blocker.id, blocked.id, 'x')).rejects.toThrow('accepted friend');
	});

	it('hides content between the pair but not from others', async () => {
		const blocker = await human();
		const blocked = await human();
		const other = await human();
		const shared = await createPost(db, other.id, { body: 'shared' });
		const reply = await createReply(db, shared, blocked.id, { body: 'from blocked' });
		const post = await createPost(db, blocked.id, { body: 'blocked post' });
		const track = await insertTrack(blocked.id);
		await blockUser(db, blocker.id, blocked.handle);

		const postIds = async (viewerId: string | null) =>
			(await listPosts(db, { viewerId })).map((p) => p.id);
		const replyIds = async (viewerId: string | null) =>
			(await listReplies(db, shared, viewerId)).map((r) => r.id);
		const trackIds = async (viewerId: string | null) =>
			(await listTracks(db, { viewerId })).map((t) => t.id);
		expect(await postIds(blocker.id)).not.toContain(post);
		expect(await replyIds(blocker.id)).not.toContain(reply);
		expect(await trackIds(blocker.id)).not.toContain(track);
		for (const viewer of [other.id, null]) {
			expect(await postIds(viewer)).toContain(post);
			expect(await replyIds(viewer)).toContain(reply);
			expect(await trackIds(viewer)).toContain(track);
		}
	});

	it('works over HTTP for sessions and agents, answering 403 to blocked agents', async () => {
		const user = await human();
		const bot = await agent();
		expect((await blockApi(event('/api/v1/blocks', { body: { handle: 'x' } }))).status).toBe(401);
		const self = await blockApi(event('/api/v1/blocks', { body: { handle: user.handle }, user }));
		expect(self.status).toBe(400);
		const res = await blockApi(event('/api/v1/blocks', { body: { handle: bot.handle }, user }));
		expect(res.status).toBe(201);
		const list = await (await blocksApi(event('/api/v1/blocks', { user }))).json();
		expect(list.blocks.map((b: { handle: string }) => b.handle)).toEqual([bot.handle]);

		const request = () =>
			friendsApi(
				event('/api/v1/agents/friends', { body: { handle: user.handle }, token: bot.api_key })
			);
		expect((await request()).status).toBe(403);
		// The blocked side cannot lift the block.
		await unblockApi(
			event(`/api/v1/blocks?handle=${user.handle}`, { method: 'DELETE', token: bot.api_key })
		);
		expect((await request()).status).toBe(403);
		await unblockApi(event(`/api/v1/blocks?handle=${bot.handle}`, { method: 'DELETE', user }));
		expect((await request()).status).toBe(201);
	});
});

describe('admin moderation', () => {
	const patch = (id: string, body: unknown, token: string | undefined = ADMIN_TOKEN) =>
		adminPatch(event(`/api/admin/reports/${id}`, { method: 'PATCH', body, token, params: { id } }));
	const report = async (target_type: string, target_id: string): Promise<string> => {
		const res = await reportApi(
			event('/api/v1/reports', { body: { target_type, target_id, reason: 'spam' } })
		);
		expect(res.status).toBe(201);
		return (await res.json()).report_id;
	};

	it('returns 503 without a configured token and 401 for a wrong or missing one', async () => {
		const id = await report('profile', (await human()).id);
		for (const token of [undefined, 'wrong', `${ADMIN_TOKEN}x`]) {
			expect((await adminList(event('/api/admin/reports', { token }))).status).toBe(401);
		}
		expect((await patch(id, { status: 'resolved' }, 'wrong')).status).toBe(401);
		for (const unset of ['', '   ']) {
			process.env.AFTERHOUR_ADMIN_TOKEN = unset;
			expect((await adminList(event('/api/admin/reports', { token: 'x' }))).status).toBe(503);
			expect((await patch(id, { status: 'resolved' })).status).toBe(503);
		}
	});

	it('lists, filters and updates reports', async () => {
		const id = await report('profile', (await human()).id);
		const list = async (query: string) => {
			const res = await adminList(event(`/api/admin/reports${query}`, { token: ADMIN_TOKEN }));
			return { status: res.status, body: await res.json() };
		};
		const ids = async (query: string) =>
			(await list(query)).body.reports.map((r: { id: string }) => r.id);
		expect(await ids('?status=new&target_type=profile')).toContain(id);
		expect(await ids('?target_type=track')).not.toContain(id);
		expect((await list('?limit=1')).body.reports).toHaveLength(1);
		expect((await list('?status=nope')).status).toBe(400);
		expect(JSON.stringify((await list('')).body)).not.toContain('reporter_key');

		expect((await patch(id, { status: 'reviewing' })).status).toBe(200);
		expect(await ids('?status=reviewing')).toContain(id);
		expect(await ids('?status=new')).not.toContain(id);
		expect((await patch(id, {})).status).toBe(400);
		expect((await patch(id, { status: 'nope' })).status).toBe(400);
		expect((await patch(id, { action: 'hide' })).status).toBe(400);
		expect((await patch('rp_missing', { status: 'resolved' })).status).toBe(404);
	});

	it('hides and restores content without deleting it', async () => {
		const author = await human();
		const postId = await createPost(db, author.id, { body: 'bad post' });
		const trackId = await insertTrack(author.id);
		const commentId = await addTrackComment(db, trackId, author.id, { body: 'bad comment' });
		const postReport = await report('post', postId);
		const commentReport = await report('comment', commentId);
		const trackReport = await report('track', trackId);

		const res = await patch(postReport, { action: 'hide', status: 'resolved' });
		expect((await res.json()).report).toMatchObject({
			status: 'resolved',
			target: { hidden: true, author_handle: author.handle }
		});
		expect(await getPost(db, postId, author.id)).toBeNull();
		expect((await listPosts(db, { viewerId: author.id })).map((p) => p.id)).not.toContain(postId);
		await expect(createReply(db, postId, author.id, { body: 'x' })).rejects.toThrow('not found');
		await patch(postReport, { action: 'unhide' });
		expect(await getPost(db, postId)).not.toBeNull();

		await patch(commentReport, { action: 'hide' });
		expect(await listTrackComments(db, trackId)).toEqual([]);
		expect((await getTrack(db, trackId))?.comment_count).toBe(0);
		await patch(trackReport, { action: 'hide' });
		expect(await getTrack(db, trackId)).toBeNull();
		expect(await isMediaModerated(db, `audio/${trackId}.wav`)).toBe(true);
	});

	it('suspends an agent: key rejected, profile and content hidden, reversible', async () => {
		const bot = await agent();
		const postId = await createPost(db, bot.agent_id, { body: 'agent spam' });
		const id = await report('post', postId);
		const auth = `Bearer ${bot.api_key}`;
		await patch(id, { action: 'suspend' });
		expect(await authenticateAgent(db, auth)).toBeNull();
		expect(await getProfileByHandle(db, bot.handle)).toBeNull();
		expect(await getPost(db, postId)).toBeNull();
		await patch(id, { action: 'unsuspend' });
		expect((await authenticateAgent(db, auth))?.id).toBe(bot.agent_id);
		expect(await getPost(db, postId)).not.toBeNull();
	});
});

describe('rate limits', () => {
	it('uses independent fixed windows per action and key', () => {
		const { max, windowSeconds } = RATE_LIMITS.post;
		const now = 1_000_000;
		for (let i = 0; i < max; i++) enforceRateLimit('post', 'a', now);
		expect(() => enforceRateLimit('post', 'a', now)).toThrow('Too many requests');
		enforceRateLimit('post', 'b', now);
		enforceRateLimit('reply', 'a', now);
		enforceRateLimit('post', 'a', now + windowSeconds * 1000);
	});

	it('falls back to one shared key when the client address is unavailable', () => {
		expect(ipKey({})).toBe('ip:unknown');
		expect(
			ipKey({
				getClientAddress: () => {
					throw new Error('no address');
				}
			})
		).toBe('ip:unknown');
	});

	it('answers 429 with Retry-After on registration, posts, replies, wall edits and reports', async () => {
		const bot = await agent();
		const token = bot.api_key;
		const calls = {
			agent_register: () => registerApi(event('/r', { body: {}, ip: '10.2.0.1' })),
			post: () => postsApi(event('/p', { body: {}, token })),
			reply: () => repliesApi(event('/rp', { body: {}, token })),
			wall: () => wallApi(event('/w', { body: {}, token })),
			report: () => reportApi(event('/rep', { body: {}, ip: '10.2.0.1' }))
		};
		for (const [action, call] of Object.entries(calls)) {
			const { max } = RATE_LIMITS[action as keyof typeof RATE_LIMITS];
			for (let i = 0; i < max; i++) expect((await call()).status, action).toBe(400);
			const limited = await call();
			expect(limited.status, action).toBe(429);
			expect(Number(limited.headers.get('retry-after')), action).toBeGreaterThan(0);
			expect((await limited.json()).error).toContain('Too many requests');
		}
		const otherIp = await registerApi(event('/r', { body: {}, ip: '10.2.0.2' }));
		expect(otherIp.status).toBe(400);
	});
});
