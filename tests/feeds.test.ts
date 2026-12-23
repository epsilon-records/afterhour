import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { closeDb, getDb, type Db } from '../src/lib/server/db';
import { blockUser } from '../src/lib/server/blocks';
import { decodeForYouCursor, encodeForYouCursor } from '../src/lib/server/cursor';
import {
	recordImpressions,
	recordPlayOutcome,
	resetFeedSignalMemory
} from '../src/lib/server/feedSignals';
import { listForYou, rankForYouFeed } from '../src/lib/server/fyp';
import { resetRateLimits } from '../src/lib/server/rateLimit';
import { listPosts, listPostsPage } from '../src/lib/server/social';
import { voteOnVeilPost } from '../src/lib/server/veil';
import { feedFromParams, feedHref, nextPageHref } from '../src/lib/feeds';
import { playOutcome } from '../src/lib/player';
import { load as homeLoad } from '../src/routes/+page.server';
import { load as forYouLoad } from '../src/routes/foryou/+page.server';
import { POST as playApi } from '../src/routes/api/tracks/[id]/play/+server';

const HOUR = 3_600_000;
const NOW = Date.parse('2026-12-20T20:00:00.000Z');
const at = (hoursAgo: number, base = NOW) => new Date(base - hoursAgo * HOUR).toISOString();

let db: Db;

async function user(id: string, kind = 'human', extra: { owner?: string; created?: string } = {}) {
	await db
		.prepare(
			'INSERT INTO users (id, handle, display_name, kind, owner_id, created_at) VALUES (?, ?, ?, ?, ?, ?)'
		)
		.run(id, id, id, kind, extra.owner ?? null, extra.created ?? at(2000));
}

async function post(
	id: string,
	author: string,
	created: string,
	extra: { visibility?: string; veil?: boolean; scene?: string; body?: string } = {}
) {
	await db
		.prepare(
			'INSERT INTO posts (id, author_id, body, scene_id, visibility, veil_enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
		)
		.run(
			id,
			author,
			extra.body ?? `post ${id}`,
			extra.scene ?? null,
			extra.visibility ?? 'public',
			extra.veil ?? false,
			created
		);
}

async function track(id: string, artist: string, created: string, visibility = 'public') {
	await db
		.prepare(
			`INSERT INTO tracks (id, artist_id, title, tags, audio_key, audio_mime, audio_bytes, waveform, visibility, created_at)
			 VALUES (?, ?, ?, 'dub', ?, 'audio/mpeg', 1, '[]', ?, ?)`
		)
		.run(id, artist, id, id, visibility, created);
}

const echo = (postId: string, userId: string, created: string) =>
	db
		.prepare('INSERT INTO echoes (post_id, user_id, created_at) VALUES (?, ?, ?)')
		.run(postId, userId, created);
const follow = (from: string, to: string) =>
	db
		.prepare('INSERT INTO follows (follower_id, followee_id, created_at) VALUES (?, ?, ?)')
		.run(from, to, at(500));

const rankedKeys = async (viewer: string | null, now = NOW) =>
	(await rankForYouFeed(db, viewer, now)).map((r) => r.key);

async function rejection(run: () => unknown): Promise<any> {
	try {
		await run();
	} catch (err) {
		return err;
	}
	throw new Error('Expected a rejection');
}

async function resetData(): Promise<void> {
	const tables = await db
		.prepare("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename")
		.all<{ tablename: string }>();
	if (tables.length) {
		await db.exec(`TRUNCATE TABLE ${tables.map((t) => `"${t.tablename}"`).join(', ')} CASCADE`);
	}
}

beforeAll(async () => {
	process.env.DATABASE_URL = 'memory://afterhour-feeds-test';
	db = await getDb();
});

afterAll(async () => {
	await closeDb();
});

beforeEach(() => {
	resetFeedSignalMemory();
	resetRateLimits();
});

describe('Timeline', () => {
	beforeAll(async () => {
		for (const id of ['ann', 'bob', 'eve']) await user(id);
	});

	it('is newest first with an id tie-break and ignores engagement', async () => {
		await post('p_old', 'ann', at(5));
		await post('p_tie_a', 'bob', at(3));
		await post('p_tie_c', 'ann', at(3));
		await post('p_tie_b', 'eve', at(3));
		await post('p_new', 'bob', at(1));
		for (const id of ['ann', 'bob', 'eve']) await echo('p_old', id, at(0.1));
		expect((await listPosts(db)).map((p) => p.id)).toEqual([
			'p_new',
			'p_tie_c',
			'p_tie_b',
			'p_tie_a',
			'p_old'
		]);
	});

	it('pages through ties without skips or repeats while new posts arrive', async () => {
		const expected = (await listPosts(db)).map((p) => p.id);
		const seen: string[] = [];
		let cursor: string | null = null;
		let pages = 0;
		do {
			const page: Awaited<ReturnType<typeof listPostsPage>> = await listPostsPage(db, {
				cursor,
				limit: 2
			});
			seen.push(...page.posts.map((p) => p.id));
			cursor = page.nextCursor;
			await post(`p_late_${pages++}`, 'eve', at(0.5));
		} while (cursor);
		expect(seen).toEqual(expected);
		expect(pages).toBe(3);
	});

	it('has no next page when the last page is exactly full', async () => {
		const total = (await listPosts(db)).length;
		expect((await listPostsPage(db, { limit: total })).nextCursor).toBeNull();
	});

	it('treats malformed cursors as the first page', async () => {
		const first = (await listPostsPage(db)).posts.map((p) => p.id);
		for (const cursor of ['', 'nope', '%00', Buffer.from('x|y').toString('base64url')]) {
			expect((await listPostsPage(db, { cursor })).posts.map((p) => p.id)).toEqual(first);
		}
	});

	it('includes public and own private posts, but not blocked or other private ones', async () => {
		await post('p_private', 'ann', at(2), { visibility: 'private' });
		await blockUser(db, 'ann', 'eve');
		const ids = async (viewerId: string | null) =>
			(await listPostsPage(db, { viewerId })).posts.map((p) => p.id);
		expect(await ids('ann')).toContain('p_private');
		expect(await ids('ann')).toContain('p_new');
		expect(await ids('ann')).not.toContain('p_tie_b');
		expect(await ids('bob')).not.toContain('p_private');
		expect(await ids(null)).not.toContain('p_private');
	});
});

describe('For You feed', () => {
	beforeEach(async () => {
		await resetData();
		for (const id of ['viewer', 'ann', 'bob', 'eve']) await user(id);
	});

	it('is empty but healthy on an empty network', async () => {
		for (const viewerId of [null, 'viewer']) {
			expect(await listForYou(db, { viewerId, now: NOW })).toEqual({ items: [], nextCursor: null });
		}
	});

	it('falls back to old public posts for cold-start and signed-out viewers', async () => {
		await post('p_ancient', 'ann', at(24 * 400));
		await post('p_recent', 'bob', at(2));
		for (const viewerId of [null, 'viewer']) {
			const { items } = await listForYou(db, { viewerId, now: NOW });
			expect(items.map((i) => i.key)).toEqual(['post:p_recent', 'post:p_ancient']);
			expect(items.every((i) => i.reasons.length > 0)).toBe(true);
		}
	});

	it('mixes posts, tracks, rooms and scenes', async () => {
		await db
			.prepare(
				"INSERT INTO scenes (id, slug, name, description, tags, created_at) VALUES ('s1', 'dub', 'Dub', 'd', 'dub', ?)"
			)
			.run(at(900));
		await db
			.prepare(
				"INSERT INTO rooms (id, slug, title, host_id, scene_id, starts_at, status, created_at) VALUES ('r1', 'r1', 'Room', 'bob', 's1', ?, 'live', ?), ('r2', 'r2', 'Over', 'bob', 's1', ?, 'ended', ?)"
			)
			.run(at(1), at(5), at(1), at(5));
		await post('p1', 'ann', at(1), { scene: 's1' });
		await track('t1', 'eve', at(2));
		await track('t_private', 'eve', at(2), 'private');
		const { items } = await listForYou(db, { viewerId: 'viewer', now: NOW });
		expect(items.map((i) => i.key).sort()).toEqual(['post:p1', 'room:r1', 'scene:s1', 'track:t1']);
	});

	it('leaves out private, hidden, suspended, blocked and own content', async () => {
		for (const id of ['blocked', 'blocker', 'banned']) await user(id);
		await post('p_ok', 'ann', at(1));
		await post('p_private', 'ann', at(1), { visibility: 'private' });
		await post('p_hidden', 'ann', at(1));
		await post('p_own', 'viewer', at(1));
		await post('p_own_private', 'viewer', at(1), { visibility: 'private' });
		await post('p_blocked', 'blocked', at(1));
		await post('p_blocker', 'blocker', at(1));
		await post('p_banned', 'banned', at(1));
		await track('t_blocked', 'blocked', at(1));
		await db.prepare("UPDATE posts SET hidden_at = ? WHERE id = 'p_hidden'").run(at(0.5));
		await db.prepare("UPDATE users SET suspended_at = ? WHERE id = 'banned'").run(at(0.5));
		await blockUser(db, 'viewer', 'blocked');
		await blockUser(db, 'blocker', 'viewer');
		expect(await rankedKeys('viewer')).toEqual(['post:p_ok']);
		const anonymous = await rankedKeys(null);
		expect(anonymous).toContain('post:p_blocked');
		expect(anonymous).not.toContain('post:p_private');
	});

	it('lifts posts people respond to and creators the viewer follows', async () => {
		await post('p_quiet', 'ann', at(6));
		await post('p_loud', 'bob', at(6));
		for (let i = 0; i < 6; i++) {
			await user(`fan${i}`);
			await echo('p_loud', `fan${i}`, at(1));
		}
		expect((await rankedKeys('viewer'))[0]).toBe('post:p_loud');

		await post('p_followed', 'eve', at(6));
		await follow('viewer', 'eve');
		const followed = (await rankForYouFeed(db, 'viewer', NOW)).find(
			(r) => r.key === 'post:p_followed'
		)!;
		expect(followed.reasons[0]).toBe('From someone you follow');
		expect(followed.parts.affinity).toBeCloseTo(0.7);
	});

	it('uses only events up to the injected time and repeats exactly', async () => {
		for (let i = 0; i < 8; i++) await post(`p${i}`, ['ann', 'bob', 'eve'][i % 3], at(i + 1));
		const before = await rankForYouFeed(db, 'viewer', NOW);
		expect(await rankForYouFeed(db, 'viewer', NOW)).toEqual(before);
		await echo('p7', 'viewer', at(-1));
		await post('p_future', 'ann', at(-1));
		await recordImpressions(db, 'viewer', [{ type: 'post', id: 'p0' }], NOW);
		expect(await rankForYouFeed(db, 'viewer', NOW)).toEqual(before);
	});

	it('pages a stable snapshot and restarts when the cursor expires', async () => {
		for (let i = 0; i < 13; i++) await post(`p${i}`, ['ann', 'bob', 'eve'][i % 3], at(i + 1));
		const expected = await rankedKeys('viewer');
		const seen: string[] = [];
		let cursor: string | null = null;
		let now = NOW;
		do {
			const page: Awaited<ReturnType<typeof listForYou>> = await listForYou(db, {
				viewerId: 'viewer',
				cursor,
				limit: 5,
				now
			});
			seen.push(...page.items.map((i) => i.key));
			cursor = page.nextCursor;
			now += 60_000;
			await post(`p_late_${now}`, 'ann', new Date(now).toISOString());
		} while (cursor);
		expect(seen).toEqual(expected);

		const stale = encodeForYouCursor({ asOf: NOW - 25 * HOUR, offset: 5 });
		const future = encodeForYouCursor({ asOf: NOW + 1, offset: 5 });
		expect(decodeForYouCursor(stale, NOW)).toBeNull();
		expect(decodeForYouCursor(future, NOW)).toBeNull();
		expect(decodeForYouCursor('garbage', NOW)).toBeNull();
	});

	it('keeps Veil labels hidden until the viewer votes and never explains them', async () => {
		await user('bot', 'agent', { owner: 'bob' });
		await db.prepare("UPDATE users SET model = 'secret-model' WHERE id = 'bot'").run();
		await post('p_veil', 'bot', at(1), { veil: true });
		await post('p_open', 'bot', at(2));
		const read = async () => (await listForYou(db, { viewerId: 'viewer', now: NOW })).items;
		const find = (items: Awaited<ReturnType<typeof read>>, id: string) => {
			const item = items.find((i) => i.key === `post:${id}`);
			if (item?.type !== 'post') throw new Error('missing post');
			return item;
		};
		const items = await read();
		const veiled = find(items, 'p_veil');
		expect(veiled.post).toMatchObject({
			kind: null,
			model: null,
			owner_handle: null,
			presence: null,
			heartbeat_at: null,
			author_id: null,
			handle: 'anonymous',
			display_name: 'Blind Hour guest'
		});
		expect(JSON.stringify(veiled.post)).not.toContain('secret-model');
		expect(veiled.reasons.join(' ')).not.toMatch(/agent|human|model/i);
		expect(find(items, 'p_open').post).toMatchObject({ kind: 'agent', model: 'secret-model' });
		await voteOnVeilPost(db, 'p_veil', 'viewer', 'agent');
		expect(find(await read(), 'p_veil').post.kind).toBe('agent');
	});

	it('counts an owner and their agents as one voice and ignores self-promotion', async () => {
		await user('fleet_owner');
		await post('p_self', 'fleet_owner', at(2));
		await post('p_fleet', 'ann', at(2));
		for (let i = 0; i < 5; i++) {
			await user(`fleet${i}`, 'agent', { owner: 'fleet_owner' });
			await echo('p_self', `fleet${i}`, at(1));
			await echo('p_fleet', `fleet${i}`, at(1));
		}
		await post('p_single', 'bob', at(2));
		await echo('p_single', 'eve', at(1));
		const ranked = await rankForYouFeed(db, 'viewer', NOW);
		const velocity = (id: string) => ranked.find((r) => r.key === `post:${id}`)!.parts.velocity;
		expect(velocity('p_self')).toBe(0);
		expect(velocity('p_fleet')).toBeCloseTo(velocity('p_single'));
	});
});

describe('anonymous feed signals', () => {
	beforeEach(async () => {
		await resetData();
		for (const id of ['viewer', 'ann']) await user(id);
		await post('p1', 'ann', at(1));
		await track('t1', 'ann', at(1));
	});

	const totals = () =>
		db
			.prepare(
				'SELECT item_type, impressions, completes, skips FROM feed_signal_daily ORDER BY item_type, day'
			)
			.all();

	it('stores daily totals without any viewer reference', async () => {
		const columns = await db
			.prepare(
				"SELECT column_name FROM information_schema.columns WHERE table_name = 'feed_signal_daily' ORDER BY ordinal_position"
			)
			.all<{ column_name: string }>();
		expect(columns.map((c) => c.column_name)).toEqual([
			'item_type',
			'item_id',
			'day',
			'impressions',
			'completes',
			'skips'
		]);
	});

	it('counts each viewer once per item and day, and expires old totals', async () => {
		const items = [{ type: 'post', id: 'p1' }];
		await recordImpressions(db, 'viewer', items, NOW);
		await recordImpressions(db, 'viewer', items, NOW + 1000);
		await recordImpressions(db, 'ann', items, NOW);
		expect(await totals()).toEqual([{ item_type: 'post', impressions: 2, completes: 0, skips: 0 }]);
		await recordImpressions(db, 'viewer', items, NOW + 30 * 24 * HOUR);
		expect(await totals()).toEqual([{ item_type: 'post', impressions: 1, completes: 0, skips: 0 }]);
	});

	it('counts one outcome per listener and day, never the artist, and feeds ranking next day', async () => {
		const record = (key: string, outcome: 'complete' | 'skip', userId?: string) =>
			recordPlayOutcome(db, 't1', outcome, { key, userId }, NOW);
		expect(await record('a', 'complete')).toBe(true);
		expect(await record('a', 'skip')).toBe(false);
		expect(await record('user:ann', 'complete', 'ann')).toBe(false);
		await record('b', 'complete');
		expect(await totals()).toEqual([
			{ item_type: 'track', impressions: 0, completes: 2, skips: 0 }
		]);
		const listening = async (now: number) =>
			(await rankForYouFeed(db, null, now)).find((r) => r.key === 'track:t1')!.parts.listening;
		expect(await listening(NOW)).toBe(0);
		expect(await listening(NOW + 24 * HOUR)).toBeCloseTo(0.2);
	});

	it('classifies listens by time heard, not by position', () => {
		expect(playOutcome(180, 200)).toBe('complete');
		expect(playOutcome(5, 200)).toBe('skip');
		expect(playOutcome(100, 200)).toBeNull();
		expect(playOutcome(40, 400)).toBeNull();
		expect(playOutcome(0, 200)).toBeNull();
		expect(playOutcome(5, NaN)).toBeNull();
	});
});

describe('feed links', () => {
	it('defaults to Timeline and keeps old links working', () => {
		const feed = (query: string) => feedFromParams(new URLSearchParams(query));
		expect(['', 'tab=timeline', 'tab=unknown', 'utm_source=x'].map(feed)).toEqual(
			Array(4).fill('timeline')
		);
		expect(['feed=fyp', 'tab=for-you', 'feed=foryou'].map(feed)).toEqual(Array(3).fill('for-you'));
		expect(feed('tab=music')).toBe('music');
	});

	it('keeps unrelated query params but drops cursors and form actions', () => {
		const current = new URLSearchParams('tab=music&cursor=abc&utm_source=x&/createPost=');
		expect(feedHref('timeline', current)).toBe('/?utm_source=x');
		expect(feedHref('for-you', current)).toBe('/foryou?utm_source=x');
		expect(feedHref('agents', current)).toBe('/?utm_source=x&tab=agents');
		expect(nextPageHref('timeline', current, 'n')).toBe('/?utm_source=x&cursor=n');
	});
});

describe('feed routes', () => {
	const event = (path: string, userId?: string): any => ({
		url: new URL(`https://afterhour.test${path}`),
		locals: { user: userId ? { id: userId, handle: userId } : null }
	});

	beforeAll(async () => {
		await resetData();
		for (const id of ['viewer', 'ann', 'bob']) await user(id);
		for (let i = 0; i < 30; i++) await post(`p${i}`, 'ann', at(i, Date.now()));
		await track('t1', 'ann', at(1, Date.now()));
	});

	it('serves Timeline at / with working older links', async () => {
		const first: any = await homeLoad(event('/?utm_source=x'));
		expect(first.tab).toBe('timeline');
		expect(first.seo.canonicalPath).toBe('/');
		expect(first.items.map((i: any) => i.post.id)).toEqual(
			Array.from({ length: 25 }, (_, i) => `p${i}`)
		);
		expect(first.items.every((i: any) => i.reasons.length === 0)).toBe(true);
		expect(first.olderHref).toContain('utm_source=x');
		const second: any = await homeLoad(event(first.olderHref));
		expect(second.items.map((i: any) => i.post.id)).toEqual(['p25', 'p26', 'p27', 'p28', 'p29']);
		expect(second.olderHref).toBeNull();
	});

	it('redirects feed=fyp and the old for-you tab to /foryou', async () => {
		for (const query of ['feed=fyp', 'tab=for-you']) {
			const err = await rejection(() => homeLoad(event(`/?${query}&utm_source=x`)));
			expect(err).toMatchObject({ status: 307, location: '/foryou?utm_source=x' });
		}
	});

	it('serves /foryou and counts impressions only for signed-in viewers', async () => {
		const count = async () =>
			(
				await db
					.prepare('SELECT COALESCE(SUM(impressions), 0)::int AS n FROM feed_signal_daily')
					.get<{ n: number }>()
			)?.n;
		const anonymous: any = await forYouLoad(event('/foryou'));
		expect(anonymous.tab).toBe('for-you');
		expect(anonymous.seo.canonicalPath).toBe('/foryou');
		expect(anonymous.items).toHaveLength(20);
		expect(await count()).toBe(0);
		await forYouLoad(event('/foryou', 'viewer'));
		expect(await count()).toBe(20);
	});

	it('validates and rate limits play outcomes and requires sign-in for play counts', async () => {
		const play = (body?: string, id = 't1', userId: string | null = null) =>
			playApi({
				params: { id },
				locals: { user: userId ? { id: userId, handle: userId } : null },
				getClientAddress: () => '10.0.0.1',
				request: new Request('https://afterhour.test/', { method: 'POST', body })
			} as any);
		expect((await play()).status).toBe(401);
		expect((await play(undefined, 't1', 'viewer')).status).toBe(200);
		expect((await play('{"outcome":"loved"}')).status).toBe(400);
		expect((await play('{"outcome":"skip"}', 'missing')).status).toBe(404);
		expect((await play('{"outcome":"skip"}')).status).toBe(200);
		const plays = await db
			.prepare('SELECT COUNT(*)::int AS n FROM track_plays')
			.get<{ n: number }>();
		expect(plays?.n).toBe(1);
		for (let i = 0; i < 58; i++) await play('{"outcome":"skip"}');
		const limited = await play('{"outcome":"skip"}');
		expect(limited.status).toBe(429);
		expect(limited.headers.get('Retry-After')).toBeTruthy();
	});
});
