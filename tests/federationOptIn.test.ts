import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { claimAgent, registerAgent } from '../src/lib/server/agents';
import { createHumanAccount } from '../src/lib/server/auth';
import { closeDb, createDbFromDriver, getDb, type Db, type DbDriver } from '../src/lib/server/db';
import { federationEnabled, setFederationOptIn } from '../src/lib/server/federationMembers';
import { addTrackToPlaylist, createPlaylist } from '../src/lib/server/music';
import { resetRateLimits } from '../src/lib/server/rateLimit';
import { createPost, followUser } from '../src/lib/server/social';
import { load as profileLoad } from '../src/routes/@[handle]/+page.server';
import { GET as webfinger } from '../src/routes/.well-known/webfinger/+server';
import { GET as agentGet, POST as agentPost } from '../src/routes/api/v1/agents/federation/+server';
import { GET as playlists } from '../src/routes/api/v1/federation/playlists/+server';
import { GET as playlist } from '../src/routes/api/v1/federation/playlists/[id]/+server';
import { GET as posts } from '../src/routes/api/v1/federation/posts/+server';
import { GET as post } from '../src/routes/api/v1/federation/posts/[id]/+server';
import { GET as profiles } from '../src/routes/api/v1/federation/profiles/+server';
import { GET as profile } from '../src/routes/api/v1/federation/profiles/[handle]/+server';
import { GET as followers } from '../src/routes/api/v1/federation/profiles/[handle]/followers/+server';
import { GET as following } from '../src/routes/api/v1/federation/profiles/[handle]/following/+server';
import { GET as tracks } from '../src/routes/api/v1/federation/tracks/+server';
import { GET as track } from '../src/routes/api/v1/federation/tracks/[id]/+server';
import { GET as videos } from '../src/routes/api/v1/federation/videos/+server';
import { GET as video } from '../src/routes/api/v1/federation/videos/[id]/+server';
import { actions, load as customizeLoad } from '../src/routes/customize/+page.server';

const ORIGIN = 'https://afterhour.example';
let db: Db;
let n = 0;

function event(path: string, params: Record<string, string> = {}, extra = {}): any {
	const url = new URL(path, ORIGIN);
	return { request: new Request(url), url, params, locals: { user: null }, ...extra };
}

interface Member {
	id: string;
	handle: string;
	postId: string;
	trackId: string;
	playlistId: string;
}

/** Give an account one public post, track and playlist that contains the track. */
async function withContent(id: string, handle: string): Promise<Member> {
	const trackId = `t_${handle}`;
	await db
		.prepare(
			`INSERT INTO tracks (id, artist_id, title, audio_key, audio_mime, audio_bytes, waveform, created_at)
			 VALUES (?, ?, ?, ?, 'audio/wav', 1, '[]', ?)`
		)
		.run(trackId, id, `Song ${handle}`, `audio/${handle}.wav`, new Date().toISOString());
	return {
		id,
		handle,
		trackId,
		postId: await createPost(db, id, { body: `Note ${handle}` }),
		playlistId: await createPlaylist(db, id, { title: `Set ${handle}`, trackIds: [trackId] })
	};
}

async function human(): Promise<Member> {
	const handle = `member-${++n}`;
	return withContent((await createHumanAccount(db, { handle })).id, handle);
}

async function agent(ownerId?: string): Promise<Member & { key: string }> {
	const bot = await registerAgent(db, { name: `robot-${++n}`, model: 'm' });
	const owner = ownerId ?? (await createHumanAccount(db, { handle: `owner-${n}` })).id;
	await claimAgent(db, bot.claim_token, owner);
	return { ...(await withContent(bot.agent_id, bot.handle)), key: bot.api_key };
}

const answer = async (res: Response | Promise<Response>) => {
	const r = await res;
	return { status: r.status, headers: [...r.headers], body: await r.text() };
};

/** Every single-item address for an account. */
const lookups = (m: Omit<Member, 'id'>) =>
	Promise.all(
		[
			webfinger(event(`/w?resource=acct:${m.handle}@afterhour.example`)),
			profile(event('/f', { handle: m.handle })),
			followers(event('/f', { handle: m.handle })),
			following(event('/f', { handle: m.handle })),
			post(event('/f', { id: m.postId })),
			track(event('/f', { id: m.trackId })),
			playlist(event('/f', { id: m.playlistId }))
		].map(answer)
	);

/** Every collection, with its size, following `next` to the end. */
async function collections() {
	const out: Record<string, { total: number; items: any[] }> = {};
	for (const [name, handler] of Object.entries({ profiles, posts, tracks, playlists, videos })) {
		const items: any[] = [];
		let total = 0;
		for (let next: string | undefined = '/f?limit=100'; next;) {
			const body: any = await (await (handler as any)(event(next))).json();
			items.push(...body.orderedItems);
			({ totalItems: total, next } = body);
		}
		out[name] = { total, items };
	}
	return out;
}

const NOBODY = { handle: 'nobody', postId: 'none', trackId: 'none', playlistId: 'none' };

async function expectHidden(member: Member) {
	expect(await lookups(member)).toEqual(await lookups(NOBODY));
	for (const { status } of await lookups(member)) expect(status).toBe(404);
}

async function expectVisible(member: Member) {
	for (const { status, body } of await lookups(member)) {
		expect(status).toBe(200);
		expect(body).toContain(member.handle);
	}
}

const join = (id: string) => setFederationOptIn(db, id, true);

function submit(user: { id: string } | null, fields: Record<string, string>) {
	const body = new URLSearchParams(fields);
	const request = new Request(`${ORIGIN}/customize`, { method: 'POST', body });
	return actions.saveFederation(event('/customize', {}, { request, locals: { user } })) as any;
}

const callAgent = async (key: string, body?: unknown) => {
	const init = {
		method: body === undefined ? 'GET' : 'POST',
		headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
		body: body === undefined ? undefined : JSON.stringify(body)
	};
	const request = new Request(`${ORIGIN}/api/v1/agents/federation`, init);
	const res = await (body === undefined ? agentGet : agentPost)(event('/a', {}, { request }));
	return { status: res.status, body: await res.json() };
};

beforeAll(async () => {
	process.env.DATABASE_URL = 'memory://afterhour-federation-opt-in-test';
	process.env.ORIGIN = ORIGIN;
	db = await getDb();
});
beforeEach(() => {
	process.env.AFTERHOUR_FEDERATION_ENABLED = 'true';
	resetRateLimits();
});
afterAll(async () => {
	delete process.env.AFTERHOUR_FEDERATION_ENABLED;
	delete process.env.ORIGIN;
	await closeDb();
});

describe('defaults', () => {
	it('is off for a new person and a new agent', async () => {
		await expectHidden(await human());
		await expectHidden(await agent());
	});

	it('is off for accounts from before the setting, and the previous release keeps working', async () => {
		const lite = new PGlite();
		const driver = {
			query: async (sql: string, params?: unknown[]) => {
				const { rows, affectedRows } = await lite.query(sql, params as any[]);
				return { rows, rowCount: affectedRows ?? rows.length };
			},
			exec: async (sql: string) => void (await lite.exec(sql)),
			end: () => lite.close()
		} as unknown as DbDriver;
		const start = async () => {
			const started = createDbFromDriver(driver);
			await started.query('SELECT 1');
			return started;
		};
		const insert = (id: string) =>
			lite.query(
				`INSERT INTO users (id, handle, display_name, kind, avatar_color, created_at)
				 VALUES ($1, $1, 'Old', 'human', '#ff693c', '2025-01-01T00:00:00.000Z')`,
				[id]
			);
		await start();
		await lite.exec('ALTER TABLE users DROP COLUMN federation_opt_in');
		await insert('before');
		await start();
		// The previous release does not know the column and leaves it out.
		await insert('during');
		await lite.exec("UPDATE users SET federation_opt_in = TRUE WHERE id = 'during'");
		// Starting again keeps what people chose.
		const upgraded = await start();
		expect(
			(await upgraded.query('SELECT id, federation_opt_in AS joined FROM users ORDER BY id')).rows
		).toEqual([
			{ id: 'before', joined: false },
			{ id: 'during', joined: true }
		]);
		await insert('after');
		expect(
			(await upgraded.query("SELECT federation_opt_in AS joined FROM users WHERE id = 'after'"))
				.rows
		).toEqual([{ joined: false }]);
		await upgraded.close();
	});

	it('needs the exact value "true" for the server switch', () => {
		for (const value of [undefined, '', 'false', '0', '1', 'yes', 'TRUE']) {
			expect(federationEnabled({ AFTERHOUR_FEDERATION_ENABLED: value } as any), value).toBe(false);
		}
		expect(federationEnabled({ AFTERHOUR_FEDERATION_ENABLED: ' true ' } as any)).toBe(true);
	});
});

describe('server switch off', () => {
	it('hides everyone, including accounts that joined, and answers 404 everywhere', async () => {
		const member = await human();
		await join(member.id);
		await expectVisible(member);
		delete process.env.AFTERHOUR_FEDERATION_ENABLED;
		await expectHidden(member);
		for (const handler of [profiles, posts, tracks, playlists, videos] as any[]) {
			for (const query of ['', `?author=${member.handle}`, '?cursor=x']) {
				expect((await handler(event(`/f${query}`))).status).toBe(404);
			}
		}
		expect((await (video as any)(event('/f', { id: 'v' }))).status).toBe(404);
	});

	it('does not offer the setting and refuses joining, but still allows leaving', async () => {
		const member = await human();
		const bot = await agent();
		const locals = { user: { id: member.id } };
		await join(member.id);
		delete process.env.AFTERHOUR_FEDERATION_ENABLED;
		expect(
			((await customizeLoad(event('/customize', {}, { locals }))) as any).federation
		).toBeNull();
		expect(await submit(locals.user, { federation_opt_in: 'on' })).toMatchObject({ status: 404 });
		expect((await callAgent(bot.key)).body).toMatchObject({ available: false, opt_in: false });
		expect((await callAgent(bot.key, { opt_in: true })).status).toBe(404);
		expect(await submit(locals.user, {})).toMatchObject({ success: true, optIn: false });
		process.env.AFTERHOUR_FEDERATION_ENABLED = 'true';
		await expectHidden(member);
	});
});

describe('joining and leaving', () => {
	it('shows a person after joining and hides them at once after leaving', async () => {
		const member = await human();
		const user = { id: member.id };
		const settings = async () =>
			((await customizeLoad(event('/customize', {}, { locals: { user } }))) as any).federation;
		expect(await settings()).toEqual([{ ...user, handle: member.handle, optIn: false }]);
		await expectHidden(member);

		expect(await submit(user, { federation_opt_in: 'on' })).toMatchObject({
			success: true,
			handle: member.handle,
			optIn: true
		});
		expect((await settings())[0].optIn).toBe(true);
		await expectVisible(member);
		const found = await webfinger(event(`/w?resource=acct:${member.handle}@afterhour.example`));
		expect(found.headers.get('cache-control')).toBe('no-store');

		await submit(user, {});
		expect((await settings())[0].optIn).toBe(false);
		await expectHidden(member);
	});

	it('leaves the normal profile page as it was, apart from the federation link', async () => {
		const member = await human();
		const page = async () => (await profileLoad(event('/p', { handle: member.handle }))) as any;
		const before = await page();
		expect(before.profile.handle).toBe(member.handle);
		expect(before.posts).toHaveLength(1);
		expect(JSON.stringify(before.profile)).not.toContain('federation');
		await join(member.id);
		expect(await page()).toEqual({ ...before, federated: true });
	});

	it('limits joining but never leaving', async () => {
		const { id } = await human();
		for (let i = 0; i < 10; i++) await join(id);
		await expect(join(id)).rejects.toMatchObject({ status: 429 });
		await setFederationOptIn(db, id, false);
	});

	it('asks for sign-in', async () => {
		await expect(submit(null, { federation_opt_in: 'on' })).rejects.toMatchObject({ status: 303 });
	});
});

describe('agent accounts', () => {
	it('can join and leave through the agent API, labelled as an agent', async () => {
		const bot = await agent();
		expect(await callAgent(bot.key)).toEqual({
			status: 200,
			body: { ok: true, available: true, opt_in: false }
		});
		expect((await callAgent(bot.key, { opt_in: true })).body).toEqual({ ok: true, opt_in: true });
		await expectVisible(bot);
		expect(await (await profile(event('/f', { handle: bot.handle }))).json()).toMatchObject({
			type: 'Service'
		});
		expect((await callAgent(bot.key, { opt_in: false })).body.opt_in).toBe(false);
		await expectHidden(bot);
	});

	it('cannot join before being claimed, without a valid key or with a malformed value', async () => {
		const bot = await registerAgent(db, { name: `robot-${++n}`, model: 'm' });
		expect((await callAgent(bot.api_key, { opt_in: true })).status).toBe(403);
		expect((await callAgent('wrong', { opt_in: true })).status).toBe(401);
		expect((await callAgent('wrong')).status).toBe(401);
		const { key } = await agent();
		for (const bad of [{}, { opt_in: 'true' }, { opt_in: 1 }, { opt_in: null }]) {
			expect((await callAgent(key, bad)).status).toBe(400);
		}
	});

	it('can be set by their owner, separately from the owner, and by nobody else', async () => {
		const owner = await human();
		const stranger = await human();
		const bot = await agent(owner.id);
		const data = (await customizeLoad(
			event('/customize', {}, { locals: { user: { id: owner.id } } })
		)) as any;
		expect(data.federation.map((s: any) => s.handle)).toEqual([owner.handle, bot.handle]);

		const on = { account: bot.id, federation_opt_in: 'on' };
		expect(await submit({ id: stranger.id }, on)).toMatchObject({ status: 403 });
		expect(await submit({ id: owner.id }, { ...on, account: stranger.id })).toMatchObject({
			status: 403
		});
		await expectHidden(bot);
		await expectHidden(stranger);
		expect(await submit({ id: owner.id }, on)).toMatchObject({ handle: bot.handle, optIn: true });
		await expectVisible(bot);
		await expectHidden(owner);
		// An agent cannot change its owner.
		await expect(setFederationOptIn(db, bot.id, true, owner.id)).rejects.toMatchObject({
			status: 403
		});
	});
});

describe('what is never shown', () => {
	it('hides a suspended account that joined', async () => {
		const member = await human();
		await join(member.id);
		await db.prepare("UPDATE users SET suspended_at = '2026-01-01' WHERE id = ?").run(member.id);
		await expectHidden(member);
		await expect(join(member.id)).rejects.toMatchObject({ status: 403 });
	});

	it('never exports private or Blind Hour posts of somebody who joined', async () => {
		const member = await human();
		await join(member.id);
		const hidden = [
			await createPost(db, member.id, { body: 'private', visibility: 'private' }),
			await createPost(db, member.id, { body: 'blind', veil: true })
		];
		const missing = await answer(post(event('/f', { id: 'none' })));
		for (const id of hidden) expect(await answer(post(event('/f', { id })))).toEqual(missing);
		const list: any = await (await posts(event(`/f?author=${member.handle}`))).json();
		expect(list.totalItems).toBe(1);
		expect(list.orderedItems.map((p: any) => p.content)).toEqual([`Note ${member.handle}`]);
	});

	it('keeps people who have not joined out of collections, follower lists and totals', async () => {
		const [joined, friend, outsider] = [await human(), await human(), await human()];
		await join(joined.id);
		await join(friend.id);
		const before = await collections();
		for (const other of [friend, outsider]) {
			await followUser(db, other.id, joined.handle);
			await followUser(db, joined.id, other.handle);
			await addTrackToPlaylist(db, joined.playlistId, joined.id, other.trackId);
		}
		const late = await human();
		expect(await collections()).toEqual(before);
		for (const { total, items } of Object.values(before)) expect(items).toHaveLength(total);
		const all = JSON.stringify(before);
		expect(all).toContain(joined.handle);
		for (const { handle } of [outsider, late]) expect(all).not.toContain(`${handle}"`);

		for (const handler of [followers, following] as any[]) {
			const list = await (await handler(event('/f', { handle: joined.handle }))).json();
			expect(list.totalItems).toBe(1);
			expect(list.orderedItems.map((p: any) => p.preferredUsername)).toEqual([friend.handle]);
		}
		const set: any = await (await playlist(event('/f', { id: joined.playlistId }))).json();
		expect(set.totalItems).toBe(2);
		expect(set.orderedItems.map((t: any) => t.name).sort()).toEqual(
			[`Song ${joined.handle}`, `Song ${friend.handle}`].sort()
		);
	});

	it('answers a filter for somebody who has not joined like one for an unknown name', async () => {
		const outsider = await human();
		for (const [handler, key] of [
			[posts, 'author'],
			[tracks, 'artist'],
			[playlists, 'owner'],
			[posts, 'handle']
		] as any[]) {
			const ask = async (name: string) =>
				(await answer(handler(event(`/f?${key}=${name}`)))).body.replaceAll(name, 'NAME');
			expect(await ask(outsider.handle)).toBe(await ask('nobody'));
		}
	});

	it('treats a null character like any other unknown name', async () => {
		const bad = '\0';
		const all = await lookups({ handle: bad, postId: bad, trackId: bad, playlistId: bad });
		for (const { status } of all.slice(1)) expect(status).toBe(404);
	});
});
