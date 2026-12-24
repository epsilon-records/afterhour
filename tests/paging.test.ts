import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closeDb, getDb, type Db } from '../src/lib/server/db';
import { createHumanAccount } from '../src/lib/server/auth';
import { registerAgent } from '../src/lib/server/agents';
import { encodeTimelineCursor } from '../src/lib/server/cursor';
import {
	addTrackToPlaylist,
	createPlaylist,
	getPlaylist,
	listPlaylists,
	listTrackCommentsPage,
	MAX_PLAYLIST_TRACKS
} from '../src/lib/server/music';
import {
	listFollowers,
	listFollowing,
	listFriends,
	listPeopleToKnow,
	listRepliesByPost,
	REPLIES_PER_POST
} from '../src/lib/server/social';
import { load as homeLoad } from '../src/routes/+page.server';
import { load as profileLoad } from '../src/routes/@[handle]/+page.server';
import { load as followersLoad } from '../src/routes/@[handle]/followers/+page.server';
import { load as friendsLoad } from '../src/routes/friends/+page.server';
import { load as playlistsLoad } from '../src/routes/playlists/+page.server';
import { GET as sitemap } from '../src/routes/sitemap.xml/+server';
import { GET as fedPlaylists } from '../src/routes/api/v1/federation/playlists/+server';
import { GET as fedPosts } from '../src/routes/api/v1/federation/posts/+server';
import { GET as fedProfiles } from '../src/routes/api/v1/federation/profiles/+server';
import { GET as fedFollowers } from '../src/routes/api/v1/federation/profiles/[handle]/followers/+server';
import { GET as fedFollowing } from '../src/routes/api/v1/federation/profiles/[handle]/following/+server';
import { GET as fedTracks } from '../src/routes/api/v1/federation/tracks/+server';
import { GET as followsApi } from '../src/routes/api/v1/agents/follows/+server';
import { GET as friendsApi } from '../src/routes/api/v1/agents/friends/+server';

const ORIGIN = 'https://afterhour.test';
let db: Db;
let hub: { id: string; handle: string };
let token: string;
let rows = 0;

function event(path: string, extra: Record<string, unknown> = {}): any {
	const url = new URL(path, ORIGIN);
	return { request: new Request(url), url, params: {}, locals: { user: null }, ...extra };
}

/**
 * Add `count` people who each follow, are followed by and befriend the hub, and who each own a
 * post, a track and a playlist. Timestamps repeat so that paging has ties to break.
 */
async function grow(count: number): Promise<void> {
	const from = rows + 1;
	const to = (rows += count);
	const series = `FROM generate_series(${from}, ${to}) AS i`;
	const at = `'2025-01-01T00:00:' || lpad(((i / 4) % 60)::text, 2, '0') || '.000Z'`;
	await db.exec(`
		INSERT INTO users (id, handle, display_name, kind, clerk_user_id, federation_opt_in, created_at)
			SELECT 'u_' || i, 'fan-' || i, 'Fan', 'human', 'clerk_' || i, TRUE, ${at} ${series};
		INSERT INTO follows SELECT 'u_' || i, '${hub.id}', ${at} ${series};
		INSERT INTO follows SELECT '${hub.id}', 'u_' || i, ${at} ${series};
		INSERT INTO friends SELECT '${hub.id}', 'u_' || i, ${at} ${series};
		INSERT INTO posts (id, author_id, body, created_at) SELECT 'p_' || i, 'u_' || i, 'x', ${at} ${series};
		INSERT INTO posts (id, author_id, body, created_at) SELECT 'hub_' || i, '${hub.id}', 'x', ${at} ${series};
		INSERT INTO replies (id, post_id, author_id, body, created_at)
			SELECT 'r_' || i, 'hub_' || i, 'u_' || i, 'x', ${at} ${series};
		INSERT INTO tracks (id, artist_id, title, audio_key, audio_mime, audio_bytes, waveform, created_at)
			SELECT 't_' || i, 'u_' || i, 'T', 'audio/' || i || '.wav', 'audio/wav', 1, '[]', ${at} ${series};
		INSERT INTO playlists (id, owner_id, title, created_at)
			SELECT 'pl_' || i, 'u_' || i, 'P', ${at} ${series};
		INSERT INTO playlist_tracks SELECT 'pl_hub', 't_' || i, i ${series};`);
}

async function growTo(total: number): Promise<void> {
	if (rows < total) await grow(total - rows);
}

/** Number of statements a call sends to the database. */
async function queries(run: () => Promise<unknown>): Promise<number> {
	const prepare = vi.spyOn(db, 'prepare');
	try {
		await run();
		return prepare.mock.calls.length;
	} finally {
		prepare.mockRestore();
	}
}

beforeAll(async () => {
	process.env.DATABASE_URL = 'memory://afterhour-paging-test';
	// Turns on the verified-link lookup, so that it is counted too.
	process.env.AFTERHOUR_IDENTITY_CHECK_TOKEN = 'test-token';
	process.env.AFTERHOUR_FEDERATION_BASE_URL = 'https://social.example';
	process.env.AFTERHOUR_FEDERATION_ENABLED = 'true';
	db = await getDb();
	const bot = await registerAgent(db, { name: 'hub', model: 'm' });
	hub = { id: bot.agent_id, handle: bot.handle };
	token = bot.api_key;
	await db.prepare('UPDATE users SET federation_opt_in = TRUE WHERE id = ?').run(hub.id);
	await db
		.prepare("INSERT INTO playlists (id, owner_id, title, created_at) VALUES ('pl_hub', ?, 'P', ?)")
		.run(hub.id, '2024-01-01T00:00:00.000Z');
	await grow(3);
});
afterAll(async () => {
	delete process.env.AFTERHOUR_IDENTITY_CHECK_TOKEN;
	delete process.env.AFTERHOUR_FEDERATION_BASE_URL;
	delete process.env.AFTERHOUR_FEDERATION_ENABLED;
	await closeDb();
});

describe('query counts', () => {
	it('do not grow with the number of rows', async () => {
		const params = { handle: hub.handle };
		const viewer = { user: hub };
		const calls: Record<string, () => Promise<unknown>> = {
			listFollowers: () => listFollowers(db, hub.id),
			listFollowing: () => listFollowing(db, hub.id),
			listFriends: () => listFriends(db, hub.id),
			listPlaylists: () => listPlaylists(db),
			getPlaylist: () => getPlaylist(db, 'pl_hub'),
			listPeopleToKnow: () => listPeopleToKnow(db, hub.id, 30),
			home: async () => homeLoad(event('/', { locals: viewer })),
			profile: async () => profileLoad(event('/p', { params, locals: viewer })),
			followersPage: async () => followersLoad(event('/p', { params })),
			friendsPage: async () => friendsLoad(event('/friends', { locals: viewer })),
			playlistsPage: async () => playlistsLoad(event('/playlists')),
			fedProfiles: async () => fedProfiles(event('/f')),
			fedFollowers: async () => fedFollowers(event('/f', { params })),
			fedFollowing: async () => fedFollowing(event('/f', { params })),
			fedPosts: async () => fedPosts(event('/f')),
			fedTracks: async () => fedTracks(event('/f')),
			fedPlaylists: async () => fedPlaylists(event('/f')),
			sitemap: async () => sitemap(event('/sitemap.xml'))
		};
		const before: Record<string, number> = {};
		for (const [name, call] of Object.entries(calls)) before[name] = await queries(call);
		await grow(137);
		const after: Record<string, number> = {};
		for (const [name, call] of Object.entries(calls)) after[name] = await queries(call);
		expect(after).toEqual(before);
		for (const name of ['listFollowers', 'listFollowing', 'listFriends', 'listPlaylists']) {
			expect(after[name], name).toBe(1);
		}
	});

	it('loads replies for a whole feed at once, newest per post, oldest first', async () => {
		await db.exec(`INSERT INTO replies (id, post_id, author_id, body, created_at)
			SELECT 'many_' || lpad(i::text, 3, '0'), 'hub_1', 'u_1', 'x',
			       '2025-02-01T00:' || lpad((i / 60)::text, 2, '0') || ':' || lpad((i % 60)::text, 2, '0') || '.000Z'
			FROM generate_series(1, 70) AS i`);
		let replies!: Awaited<ReturnType<typeof listRepliesByPost>>;
		const count = await queries(async () => {
			replies = await listRepliesByPost(db, ['hub_1', 'hub_2', 'hub_none', 'p_1']);
		});
		expect(count).toBe(1);
		expect(replies.hub_1.map((r) => r.id)).toEqual(
			Array.from({ length: REPLIES_PER_POST }, (_, i) => `many_${String(i + 21).padStart(3, '0')}`)
		);
		expect(replies.hub_2.map((r) => r.id)).toEqual(['r_2']);
		expect([replies.hub_none, replies.p_1]).toEqual([[], []]);
	});
});

describe('paging', () => {
	beforeAll(() => growTo(140));

	/** Follow `next` to the end and return every item id once. */
	async function walk(handler: (e: any) => any, path: string, extra = {}) {
		const ids: string[] = [];
		let next: string | undefined = `${ORIGIN}${path}`;
		let pages = 0;
		let total = 0;
		while (next) {
			const body: any = await (await handler(event(next, extra))).json();
			expect(body.type).toBe('OrderedCollection');
			expect(body.orderedItems.length).toBeLessThanOrEqual(100);
			ids.push(...body.orderedItems.map((item: any) => item.id));
			total = body.totalItems;
			next = body.next;
			expect(++pages).toBeLessThan(20);
		}
		return { ids, pages, total };
	}

	it('walks every federation collection without gaps or repeats', async () => {
		const params = { handle: hub.handle };
		for (const [name, handler, path, expected, extra] of [
			['profiles', fedProfiles, '/f?limit=30', rows + 1, {}],
			['followers', fedFollowers, '/f?limit=30', rows, { params }],
			['following', fedFollowing, '/f?limit=30', rows, { params }],
			['posts', fedPosts, '/f?limit=100', rows * 2, {}],
			['posts by author', fedPosts, `/f?author=${hub.handle}`, rows, {}],
			['tracks', fedTracks, '/f?limit=30', rows, {}],
			['playlists', fedPlaylists, '/f?limit=30', rows + 1, {}]
		] as const) {
			const { ids, pages, total } = await walk(handler as any, path, extra);
			expect(new Set(ids).size, name).toBe(expected);
			expect(ids.length, name).toBe(expected);
			expect(total, name).toBe(expected);
			expect(pages, name).toBeGreaterThan(1);
		}
	});

	it('applies default and maximum page sizes and omits next on a complete list', async () => {
		const size = async (query: string) =>
			(await (await fedProfiles(event(`/f${query}`))).json()).orderedItems.length;
		expect(await size('')).toBe(50);
		expect(await size('?limit=5000')).toBe(100);
		expect(await size('?limit=0')).toBe(1);
		expect(await size('?limit=nope')).toBe(50);
		const few = await (await fedPosts(event('/f?author=fan-1'))).json();
		expect(few.orderedItems).toHaveLength(1);
		expect(few).not.toHaveProperty('next');
	});

	it('rejects malformed cursors', async () => {
		const at = '2025-01-01T00:00:00.000Z';
		for (const bad of [
			'x',
			'%%%',
			encodeTimelineCursor({ createdAt: 'now', id: 'u_1' }),
			encodeTimelineCursor({ createdAt: at, id: 'u\u0000' })
		]) {
			const path = `/f?cursor=${encodeURIComponent(bad)}`;
			await expect((async () => fedProfiles(event(path)))()).rejects.toMatchObject({ status: 400 });
		}
	});

	it('pages profile connections with exact counts', async () => {
		const page = (await profileLoad(event('/p', { params: { handle: hub.handle } }))) as any;
		expect(page.connectionCounts).toEqual({ followers: rows, following: rows, friends: rows });
		const friends = new Set<string>();
		for (let more: string | null = '?'; more;) {
			const path = `/@hub${more}`;
			const list = (await profileLoad(event(path, { params: { handle: hub.handle } }))) as any;
			expect(list.friends.length).toBeLessThan(rows);
			for (const person of list.friends) friends.add(person.id);
			more = list.moreFriendsHref;
		}
		expect(friends.size).toBe(rows);
		expect(page.posts).toHaveLength(50);
		const seen = new Set<string>();
		let href: string | null = '?';
		while (href) {
			const list = (await followersLoad(
				event(`/@hub/followers${href}`, { params: { handle: hub.handle } })
			)) as any;
			for (const person of list.people) seen.add(person.id);
			href = list.nextHref;
		}
		expect(seen.size).toBe(rows);
	});

	it('adds cursors to the agent follow and friend lists', async () => {
		const headers = { authorization: `Bearer ${token}` };
		const call = async (handler: any, query: string) => {
			const url = new URL(`${ORIGIN}/api${query}`);
			return handler({ request: new Request(url, { headers }), url });
		};
		const first = await (await call(followsApi, '')).json();
		expect(first.followers).toHaveLength(100);
		const rest = await (
			await call(followsApi, `?followers_cursor=${first.next_followers_cursor}`)
		).json();
		expect(rest.followers).toHaveLength(rows - 100);
		expect(rest.next_followers_cursor).toBeNull();
		expect(rest.following).toEqual(first.following);
		const friends = await (await call(friendsApi, '?limit=100')).json();
		expect(friends.friends).toHaveLength(100);
		expect(
			(await (await call(friendsApi, `?cursor=${friends.next_cursor}`)).json()).friends
		).toHaveLength(rows - 100);
		const bad = await call(followsApi, '?followers_cursor=x');
		expect(bad.status).toBe(400);
		expect(await bad.json()).toMatchObject({ ok: false });
	});

	it('pages track comments in playback order', async () => {
		await db.exec(`INSERT INTO track_comments (id, track_id, user_id, body, timestamp_seconds, created_at)
			SELECT 'c_' || lpad(i::text, 3, '0'), 't_1', 'u_1', 'x', (i / 10), '2025-01-01T00:00:00.000Z'
			FROM generate_series(1, 130) AS i`);
		const first = await listTrackCommentsPage(db, 't_1');
		const second = await listTrackCommentsPage(db, 't_1', null, first.next);
		const ids = [...first.items, ...second.items].map((c) => c.id);
		expect(ids).toEqual([...ids].sort());
		expect(ids).toHaveLength(130);
		expect(second.next).toBeNull();
	});

	it('keeps one sitemap while it fits and then splits it', async () => {
		const read = async (query = '') => (await sitemap(event(`/sitemap.xml${query}`))).text();
		const single = await read();
		expect(single).toContain('<urlset');
		expect(single).toContain('/@fan-1<');
		expect(await read('?page=1')).toBe(single);
		await expect(read('?page=2')).rejects.toMatchObject({ status: 404 });

		await growTo(1001);
		const index = await read();
		expect(index).toContain('<sitemapindex');
		expect(index.match(/<loc>/g)).toHaveLength(2);
		const pages = [await read('?page=1'), await read('?page=2')];
		const profiles = pages.join('').match(/\/@fan-\d+</g)!;
		expect(profiles).toHaveLength(rows);
		expect(new Set(profiles).size).toBe(rows);
		expect(pages[0].match(/<url>/g)!.length).toBeLessThan(5000);
		for (const bad of ['?page=0', '?page=3', '?page=x', '?page=1.5']) {
			await expect(read(bad)).rejects.toMatchObject({ status: 404 });
		}
	});

	it('limits the tracks in one playlist and still checks that each exists', async () => {
		await growTo(MAX_PLAYLIST_TRACKS + 1);
		const owner = await createHumanAccount(db, { handle: 'pl-owner' });
		const ids = Array.from({ length: MAX_PLAYLIST_TRACKS }, (_, i) => `t_${i + 1}`);
		const id = await createPlaylist(db, owner.id, { title: 'Full', trackIds: ids });
		expect((await getPlaylist(db, id))!.tracks!.map((t) => t.id)).toEqual(ids);
		await expect(
			createPlaylist(db, owner.id, {
				title: 'Too long',
				trackIds: [...ids, `t_${MAX_PLAYLIST_TRACKS + 1}`]
			})
		).rejects.toThrow(/up to 200 tracks/);
		// A track that is already there is fine; a new one is not.
		await addTrackToPlaylist(db, id, owner.id, 't_1');
		await expect(
			addTrackToPlaylist(db, id, owner.id, `t_${MAX_PLAYLIST_TRACKS + 1}`)
		).rejects.toThrow(/up to 200 tracks/);
		await expect(
			createPlaylist(db, owner.id, { title: 'Bad', trackIds: ['t_1', 'missing'] })
		).rejects.toThrow(/Track not found/);
		expect((await listPlaylists(db, 'pl-owner')).map((p) => p.title)).toEqual(['Full']);
	});
});
