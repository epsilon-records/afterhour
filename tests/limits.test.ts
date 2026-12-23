import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionUser } from '../src/lib/types';
import { closeDb, getDb, type Db } from '../src/lib/server/db';
import { claimAgent, registerAgent } from '../src/lib/server/agents';
import { authenticateAgent, createHumanAccount } from '../src/lib/server/auth';
import {
	createTrackFromUpload,
	getTrack,
	PLAY_DEDUPE_WINDOW_SECONDS,
	recordPlay
} from '../src/lib/server/music';
import {
	enforceRateLimit,
	ipKey,
	MAX_KEYS_PER_ACTION,
	RATE_LIMITS,
	resetRateLimits,
	trackedKeys,
	type RateLimitAction
} from '../src/lib/server/rateLimit';
import { createPost, sendFriendRequest } from '../src/lib/server/social';
import { uploadQuotaBytes } from '../src/lib/server/storage';
import { actions as homeActions } from '../src/routes/+page.server';
import { actions as profileActions } from '../src/routes/@[handle]/+page.server';
import { actions as discoverActions } from '../src/routes/discover/+page.server';
import { actions as friendsActions } from '../src/routes/friends/+page.server';
import { actions as playlistsActions } from '../src/routes/playlists/+page.server';
import { actions as playlistActions } from '../src/routes/playlists/[id]/+page.server';
import { actions as trackActions } from '../src/routes/tracks/[id]/+page.server';
import { actions as uploadActions } from '../src/routes/tracks/upload/+page.server';
import { POST as playApi } from '../src/routes/api/tracks/[id]/play/+server';
import {
	DELETE as unfollowApi,
	POST as followApi
} from '../src/routes/api/v1/agents/follows/+server';
import { POST as friendApi } from '../src/routes/api/v1/agents/friends/+server';
import { POST as cancelApi } from '../src/routes/api/v1/agents/friends/cancel/+server';
import { POST as respondApi } from '../src/routes/api/v1/agents/friends/respond/+server';
import { POST as postApi } from '../src/routes/api/v1/agents/posts/+server';
import { POST as registerApi } from '../src/routes/api/v1/agents/register/+server';
import { POST as replyApi } from '../src/routes/api/v1/agents/replies/+server';
import { POST as wallApi } from '../src/routes/api/v1/agents/wall/+server';
import { DELETE as unblockApi, POST as blockApi } from '../src/routes/api/v1/blocks/+server';

let dir: string;
let db: Db;
let n = 0;

interface Options {
	body?: unknown;
	form?: Record<string, string | File>;
	token?: string;
	user?: SessionUser | null;
	ip?: string;
	params?: Record<string, string>;
	method?: string;
}

function event(target: string, opts: Options = {}): any {
	const url = new URL(target, 'http://localhost');
	const headers: Record<string, string> = {};
	let body: BodyInit | undefined;
	if (opts.form) {
		body = new FormData();
		for (const [name, value] of Object.entries(opts.form)) body.set(name, value);
	} else if (opts.body !== undefined) {
		headers['content-type'] = 'application/json';
		body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
	}
	if (opts.token) headers.authorization = `Bearer ${opts.token}`;
	return {
		request: new Request(url, { method: opts.method ?? 'POST', headers, body }),
		url,
		params: opts.params ?? {},
		locals: { user: opts.user ?? null, sessionTokenHash: null },
		getClientAddress: () => opts.ip ?? '10.0.0.1'
	};
}

/** Status of an API response or of a page form (a redirect counts as success). */
async function statusOf(run: () => unknown): Promise<number> {
	try {
		const result = (await run()) as { status?: number } | undefined;
		return result?.status ?? 200;
	} catch (err) {
		return (err as { status: number }).status;
	}
}

const human = () => createHumanAccount(db, { handle: `lim-human-${++n}` });

/** A claimed agent as both an API key and a user, so one account can use API and page forms. */
async function claimedAgent() {
	const bot = await registerAgent(db, { name: `lim-agent-${++n}`, model: 'm' });
	await claimAgent(db, bot.claim_token, (await human()).id);
	const user = (await authenticateAgent(db, `Bearer ${bot.api_key}`))!;
	return { ...bot, user, token: bot.api_key };
}

async function insertTrack(artistId: string): Promise<string> {
	const id = `t_lim_${++n}`;
	await db
		.prepare(
			`INSERT INTO tracks (id, artist_id, title, audio_key, audio_mime, audio_bytes, waveform, created_at)
			 VALUES (?, ?, 'Track', ?, 'audio/wav', 1, '[]', ?)`
		)
		.run(id, artistId, `audio/${n}.wav`, new Date().toISOString());
	return id;
}

const storedFiles = () =>
	['audio', 'artwork'].flatMap((kind) => {
		const folder = path.join(dir, kind);
		return fs.existsSync(folder) ? fs.readdirSync(folder) : [];
	});
const audioFile = (size = 100) => new File([new Uint8Array(size)], 'a.wav', { type: 'audio/wav' });

beforeAll(async () => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afterhour-limits-'));
	process.env.AFTERHOUR_STORAGE_DIR = dir;
	process.env.DATABASE_URL = 'memory://afterhour-limits-test';
	db = await getDb();
});
beforeEach(() => {
	resetRateLimits();
	delete process.env.AFTERHOUR_UPLOAD_QUOTA_MB;
});
afterAll(async () => {
	delete process.env.AFTERHOUR_STORAGE_DIR;
	delete process.env.AFTERHOUR_UPLOAD_QUOTA_MB;
	resetRateLimits();
	await closeDb();
	fs.rmSync(dir, { recursive: true, force: true });
});

describe('one allowance per account across the API and page forms', () => {
	/** Alternate between all entry points until the limit, then expect each of them to refuse. */
	async function expectShared(action: RateLimitAction, calls: (() => unknown)[]) {
		const { max } = RATE_LIMITS[action];
		for (let i = 0; i < max; i++) {
			expect(await statusOf(calls[i % calls.length]), `${action} #${i}`).not.toBe(429);
		}
		for (const [i, call] of calls.entries()) {
			expect(await statusOf(call), `${action} entry ${i}`).toBe(429);
		}
	}

	it('follows', async () => {
		const [me, other] = [await claimedAgent(), await human()];
		const params = { handle: other.handle };
		await expectShared('follow', [
			() => followApi(event('/f', { token: me.token, body: { handle: other.handle } })),
			() => unfollowApi(event(`/f?handle=${other.handle}`, { token: me.token, method: 'DELETE' })),
			() =>
				profileActions.followAction(
					event('/p', { user: me.user, params, form: { followAction: 'follow' } })
				),
			() =>
				friendsActions.followAction(
					event('/p', { user: me.user, form: { followAction: 'unfollow', handle: other.handle } })
				)
		]);
	});

	it('friend requests and responses', async () => {
		const [me, other] = [await claimedAgent(), await human()];
		const params = { handle: other.handle };
		const send = { friendAction: 'send', handle: other.handle };
		await expectShared('friend_request', [
			() => friendApi(event('/f', { token: me.token, body: { handle: other.handle } })),
			() => profileActions.friendAction(event('/p', { user: me.user, params, form: send })),
			() => friendsActions.friendAction(event('/p', { user: me.user, form: send })),
			() => homeActions.friendAction(event('/p', { user: me.user, form: send }))
		]);
		const id = await sendFriendRequest(db, (await human()).id, me.handle);
		const respond = { friendAction: 'decline', requestId: id };
		await expectShared('friend_response', [
			() => cancelApi(event('/f', { token: me.token, body: { request_id: id } })),
			() => friendsActions.friendAction(event('/p', { user: me.user, form: respond })),
			() =>
				respondApi(event('/f', { token: me.token, body: { request_id: id, action: 'decline' } })),
			() => profileActions.friendAction(event('/p', { user: me.user, params, form: respond })),
			() => homeActions.friendAction(event('/p', { user: me.user, form: respond }))
		]);
	});

	it('blocks', async () => {
		const [me, other] = [await human(), await human()];
		const params = { handle: other.handle };
		await expectShared('block', [
			() => blockApi(event('/b', { user: me, body: { handle: other.handle } })),
			() => unblockApi(event(`/b?handle=${other.handle}`, { user: me, method: 'DELETE' })),
			() =>
				profileActions.blockAction(
					event('/p', { user: me, params, form: { blockAction: 'block' } })
				)
		]);
		expect(
			await statusOf(() =>
				blockApi(event('/b', { user: other, body: { handle: (me as SessionUser).handle } }))
			)
		).toBe(201);
	});

	it('likes, echoes and saves', async () => {
		const [me, artist] = [await human(), await human()];
		const trackId = await insertTrack(artist.id);
		const postId = await createPost(db, artist.id, { body: 'x' });
		const user = me;
		await expectShared('like', [
			() => trackActions.like(event('/t', { user, params: { id: trackId } })),
			() => discoverActions.like(event('/d', { user, form: { trackId } })),
			() => homeActions.toggleEcho(event('/h', { user, form: { postId } })),
			() => homeActions.toggleSave(event('/h', { user, form: { postId } }))
		]);
	});

	it('reposts', async () => {
		const user = await human();
		const trackId = await insertTrack(user.id);
		await expectShared('repost', [
			() => trackActions.repost(event('/t', { user, params: { id: trackId } })),
			() => discoverActions.repost(event('/d', { user, form: { trackId } }))
		]);
	});

	it('playlists', async () => {
		const user = await human();
		const trackId = await insertTrack(user.id);
		const { id } = (await db
			.prepare(
				"INSERT INTO playlists (id, owner_id, title, created_at) VALUES ('pl_lim', ?, 'P', '2025') RETURNING id"
			)
			.get<{ id: string }>(user.id))!;
		await expectShared('playlist', [
			() => playlistsActions.create(event('/p', { user, form: { title: 'Set' } })),
			() => playlistActions.addTrack(event('/p', { user, params: { id }, form: { trackId } })),
			() =>
				trackActions.addToPlaylist(
					event('/t', { user, params: { id: trackId }, form: { playlistId: id } })
				)
		]);
	});

	it('posts, replies and wall edits by claimed agents and by people', async () => {
		const me = await claimedAgent();
		const params = { handle: me.handle };
		const postId = await createPost(db, me.agent_id, { body: 'x' });
		const text = { body: 'hello' };
		await expectShared('post', [
			() => postApi(event('/p', { token: me.token, body: text })),
			() => homeActions.createPost(event('/h', { user: me.user, form: text }))
		]);
		await expectShared('reply', [
			() => replyApi(event('/r', { token: me.token, body: { ...text, post_id: postId } })),
			() => homeActions.createReply(event('/h', { user: me.user, form: { ...text, postId } }))
		]);
		await expectShared('wall', [
			() => wallApi(event('/w', { token: me.token, body: text })),
			() => profileActions.updateWall(event('/p', { user: me.user, params, form: text }))
		]);
	});

	it('uploads, before the request body is read', async () => {
		const user = await human();
		const { max } = RATE_LIMITS.upload;
		for (let i = 0; i < max; i++) {
			expect(await statusOf(() => uploadActions.default(event('/u', { user, form: {} })))).toBe(
				400
			);
		}
		const refused = event('/u', { user, form: { title: 'T', audio: audioFile() } });
		expect(await statusOf(() => uploadActions.default(refused))).toBe(429);
		expect(refused.request.bodyUsed).toBe(false);
	});
});

describe('unclaimed agents', () => {
	it('share a small allowance for posts, replies and wall edits that rises once claimed', async () => {
		const bot = await registerAgent(db, { name: `lim-new-${++n}`, model: 'm' });
		const token = bot.api_key;
		const postId = await createPost(db, (await human()).id, { body: 'x' });
		const calls = [
			() => postApi(event('/p', { token, body: { body: 'hi' } })),
			() => replyApi(event('/r', { token, body: { body: 'hi', post_id: postId } })),
			() => wallApi(event('/w', { token, body: { body: `hi ${++n}` } }))
		];
		const { max } = RATE_LIMITS.unclaimed_agent_write;
		for (let i = 0; i < max; i++) {
			expect(await statusOf(calls[i % calls.length])).toBeLessThan(300);
		}
		for (const call of calls) expect(await statusOf(call)).toBe(429);

		await claimAgent(db, bot.claim_token, (await human()).id);
		for (const call of calls) expect(await statusOf(call)).toBeLessThan(300);
		expect(RATE_LIMITS.post.max).toBeGreaterThan(max);
	});
});

describe('agent registration', () => {
	const register = (ip: string, body: unknown) => registerApi(event('/r', { ip, body }));
	const valid = () => ({ name: `lim-reg-${++n}`, model: 'm' });

	it('does not let failed requests use up the allowance of others at that address', async () => {
		const ip = '10.9.0.1';
		const bad = ['{', '[]', {}, { name: 'x' }, { name: '!', model: 'm' }, { model: 'm' }];
		for (let i = 0; i < 90; i++) expect((await register(ip, bad[i % bad.length])).status).toBe(400);
		const taken = valid();
		expect((await register(ip, taken)).status).toBe(201);
		const { max } = RATE_LIMITS.agent_register;
		for (let i = 0; i < max * 2; i++) expect((await register(ip, taken)).status).toBe(409);
		for (let i = 1; i < max; i++) expect((await register(ip, valid())).status).toBe(201);

		const limited = await register(ip, valid());
		expect(limited.status).toBe(429);
		expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
		expect((await register('10.9.0.2', valid())).status).toBe(201);
	});

	it('bounds requests that reach the database', async () => {
		const taken = valid();
		const statuses = new Set<number>();
		for (let i = 0; i <= RATE_LIMITS.agent_register_attempt.max; i++) {
			statuses.add((await register('10.9.0.3', taken)).status);
		}
		expect([...statuses]).toEqual([201, 409, 429]);
	});
});

describe('limiter memory and keys', () => {
	it('holds a bounded number of keys per action without locking anyone out', () => {
		const now = 1_000_000;
		enforceRateLimit('post', 'user:a', now);
		for (let i = 0; i < MAX_KEYS_PER_ACTION * 2; i++) enforceRateLimit('play', `ip:${i}`, now);
		expect(trackedKeys('play')).toBe(MAX_KEYS_PER_ACTION);
		expect(trackedKeys('post')).toBe(1);
		enforceRateLimit('play', 'ip:new', now);
		// Expired keys are dropped.
		enforceRateLimit('play', 'ip:later', now + 3_600_000);
		expect(trackedKeys('play')).toBe(1);
	});

	it('groups IPv6 addresses by network and keeps IPv4 apart', () => {
		const key = (address: string) => ipKey({ getClientAddress: () => address });
		expect(key('2001:db8:1:2:aaaa::1')).toBe(key('2001:DB8:1:2:ffff:1:2:3'));
		expect(key('2001:db8:1:2::1')).not.toBe(key('2001:db8:1:3::1'));
		expect(key('2001:db8::1')).toBe(key('2001:0db8:0:0:9::'));
		expect(key('::1')).toBe(key('0:0:0:0::1'));
		expect(key('::ffff:10.0.0.1')).toBe(key('10.0.0.1'));
		expect(key('10.0.0.1')).not.toBe(key('10.0.0.2'));
		expect(key('x'.repeat(5000)).length).toBeLessThan(100);
	});
});

describe('plays', () => {
	const plays = async (id: string) => (await getTrack(db, id))!.play_count;
	const play = async (id: string, opts: Options) => {
		const res = await playApi(event('/play', { ...opts, params: { id } }));
		return { status: res.status, ...(await res.json()) };
	};

	it('count once per listener and track, signed in or not', async () => {
		const [a, b] = [await human(), await human()];
		const [one, two] = [await insertTrack(a.id), await insertTrack(a.id)];
		expect(await play(one, { user: a })).toEqual({ status: 200, ok: true, counted: true });
		expect(await play(one, { user: a, ip: '10.3.0.9' })).toMatchObject({ counted: false });
		expect(await play(one, { user: b })).toMatchObject({ counted: true });
		expect(await play(one, { ip: '10.3.0.1' })).toMatchObject({ counted: true });
		expect(await play(one, { ip: '10.3.0.1' })).toMatchObject({ counted: false });
		expect(await play(one, { ip: '10.3.0.2' })).toMatchObject({ counted: true });
		expect(await plays(one)).toBe(4);
		expect(await play(two, { user: a })).toMatchObject({ counted: true });

		const stored = await db.prepare('SELECT * FROM track_plays').all();
		expect(JSON.stringify(stored)).not.toContain('10.3.0');
		expect((await play('missing', { user: a })).status).toBe(404);
	});

	it('count again in a later window, and only once for simultaneous requests', async () => {
		const id = await insertTrack((await human()).id);
		const start = Math.floor(Date.now() / 1000 / PLAY_DEDUPE_WINDOW_SECONDS);
		const at = (window: number) => (start + window) * PLAY_DEDUPE_WINDOW_SECONDS * 1000;
		const results = await Promise.all(
			Array.from({ length: 5 }, () => recordPlay(db, id, null, 'ip:1', at(0)))
		);
		expect(results.filter(Boolean)).toHaveLength(1);
		expect(await recordPlay(db, id, null, 'ip:1', at(1) - 1)).toBe(false);
		expect(await recordPlay(db, id, null, 'ip:1', at(1))).toBe(true);
		expect(await plays(id)).toBe(2);
	});

	it('are rate limited per listener', async () => {
		const id = await insertTrack((await human()).id);
		for (let i = 0; i < RATE_LIMITS.play.max; i++) {
			expect((await play(id, { ip: '10.3.1.1' })).status).toBe(200);
		}
		expect((await play(id, { ip: '10.3.1.1' })).status).toBe(429);
		expect((await play(id, { ip: '10.3.1.2' })).status).toBe(200);
	});
});

describe('upload storage', () => {
	const upload = (artistId: string, size: number, artwork?: number) =>
		createTrackFromUpload(db, artistId, {
			title: 'T',
			audio: { bytes: new Uint8Array(size), mimeType: 'audio/wav' },
			artwork: artwork ? { bytes: new Uint8Array(artwork), mimeType: 'image/png' } : null
		});

	it('uses a configurable quota with a safe default', () => {
		const megabyte = 1024 * 1024;
		expect(uploadQuotaBytes()).toBe(500 * megabyte);
		for (const [value, expected] of [
			['20', 20],
			['0.5', 0.5],
			['nope', 500],
			['-1', 500],
			['0', 500],
			['', 500]
		] as const) {
			process.env.AFTERHOUR_UPLOAD_QUOTA_MB = value;
			expect(uploadQuotaBytes(), value).toBe(expected * megabyte);
		}
	});

	it('counts audio and artwork per person and leaves nothing behind when over', async () => {
		process.env.AFTERHOUR_UPLOAD_QUOTA_MB = String(1000 / (1024 * 1024));
		const [me, other] = [await human(), await human()];
		await upload(me.id, 500, 300);
		const before = storedFiles().length;
		await expect(upload(me.id, 201)).rejects.toMatchObject({ status: 413 });
		expect(storedFiles()).toHaveLength(before);
		const viaForm = event('/u', { user: me, form: { title: 'T', audio: audioFile(201) } });
		expect(await statusOf(() => uploadActions.default(viaForm))).toBe(413);
		await upload(me.id, 200);
		await upload(other.id, 1000);
	});

	it('removes both stored files when the database insert fails', async () => {
		const me = await human();
		const before = storedFiles();
		const write = vi.spyOn(fs, 'writeFileSync');
		await db.exec("ALTER TABLE tracks ADD CONSTRAINT refuse_new CHECK (title <> 'T') NOT VALID");
		try {
			await expect(upload(me.id, 100, 50)).rejects.toThrow(/refuse_new/);
		} finally {
			await db.exec('ALTER TABLE tracks DROP CONSTRAINT refuse_new');
		}
		expect(write).toHaveBeenCalledTimes(2);
		write.mockRestore();
		expect(storedFiles()).toEqual(before);
		// The failed upload used none of the quota.
		process.env.AFTERHOUR_UPLOAD_QUOTA_MB = String(150 / (1024 * 1024));
		await upload(me.id, 100, 50);
	});

	it('removes the audio when storing the artwork fails', async () => {
		const me = await human();
		const before = storedFiles();
		const original = fs.writeFileSync;
		const write = vi.spyOn(fs, 'writeFileSync').mockImplementation((file, data) => {
			if (String(file).includes('artwork')) throw new Error('disk full');
			original(file, data);
		});
		await expect(upload(me.id, 100, 50)).rejects.toThrow('disk full');
		write.mockRestore();
		expect(storedFiles()).toEqual(before);
	});
});
