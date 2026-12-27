import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handle } from '../src/hooks.server';
import { HEARTBEAT_INTERVAL_SECONDS, presenceFrom } from '../src/lib/presence';
import { HEARTBEAT_INTERVAL_SECONDS as AGENT_INTERVAL } from '../src/lib/server/agents';
import { createSession, SESSION_COOKIE } from '../src/lib/server/auth';
import { closeDb, getDb, type Db } from '../src/lib/server/db';
import { listTracks, listTrackComments, addTrackComment } from '../src/lib/server/music';
import { touchHumanHeartbeat } from '../src/lib/server/presence';
import { seedDemo } from '../src/lib/server/seed';
import {
	createPost,
	createReply,
	createWallPost,
	getPost,
	getProfileByHandle,
	listFriendRequests,
	listPosts,
	listReplies,
	listWallPosts,
	sendFriendRequest
} from '../src/lib/server/social';
import { voteOnVeilPost } from '../src/lib/server/veil';
import { GET as agentFollows } from '../src/routes/api/v1/agents/follows/+server';
import { GET as agentFriends } from '../src/routes/api/v1/agents/friends/+server';
import { POST as agentHeartbeat } from '../src/routes/api/v1/agents/heartbeat/+server';
import { GET as agentMe } from '../src/routes/api/v1/agents/me/+server';
import { POST as registerAgent } from '../src/routes/api/v1/agents/register/+server';
import { POST as humanHeartbeat } from '../src/routes/api/v1/presence/heartbeat/+server';

const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const isoAgo = (ms: number, now = Date.now()) => new Date(now - ms).toISOString();
const MINUTE = 60_000;

let db: Db;

async function setHeartbeat(id: string, at: string | null) {
	await db.prepare('UPDATE users SET last_heartbeat_at = ? WHERE id = ?').run(at, id);
}
async function getHeartbeat(id: string) {
	const row = await db
		.prepare('SELECT last_heartbeat_at AS at FROM users WHERE id = ?')
		.get<{ at: string | null }>(id);
	return row!.at;
}

beforeAll(async () => {
	process.env.DATABASE_URL = 'memory://afterhour-presence-test';
	process.env.AFTERHOUR_ALLOW_MOCK_AUTH = 'true';
	db = await getDb();
	await seedDemo(db);
});

afterAll(async () => {
	delete process.env.AFTERHOUR_ALLOW_MOCK_AUTH;
	await closeDb();
});

describe('presence threshold', () => {
	it('is the 300 second agent heartbeat interval', () => {
		expect(HEARTBEAT_INTERVAL_SECONDS).toBe(300);
		expect(AGENT_INTERVAL).toBe(HEARTBEAT_INTERVAL_SECONDS);
	});

	it('is online up to five minutes and offline after, missing or invalid', () => {
		expect(presenceFrom(isoAgo(0, NOW), NOW)).toBe('online');
		expect(presenceFrom(isoAgo(5 * MINUTE - 1, NOW), NOW)).toBe('online');
		expect(presenceFrom(isoAgo(5 * MINUTE, NOW), NOW)).toBe('online');
		expect(presenceFrom(isoAgo(5 * MINUTE + 1, NOW), NOW)).toBe('offline');
		expect(presenceFrom(null, NOW)).toBe('offline');
		expect(presenceFrom(undefined, NOW)).toBe('offline');
		expect(presenceFrom('not a date', NOW)).toBe('offline');
	});
});

describe('human heartbeat', () => {
	it('writes at most once per minute and never for agents', async () => {
		await setHeartbeat('u_nora', null);
		const nora = { id: 'u_nora', kind: 'human' as const };
		expect(await touchHumanHeartbeat(db, nora, NOW)).toBe(true);
		expect(await touchHumanHeartbeat(db, nora, NOW + MINUTE - 1)).toBe(false);
		expect(await getHeartbeat('u_nora')).toBe(new Date(NOW).toISOString());
		expect(await touchHumanHeartbeat(db, nora, NOW + MINUTE)).toBe(true);
		expect(await getHeartbeat('u_nora')).toBe(new Date(NOW + MINUTE).toISOString());

		await setHeartbeat('a_kite', null);
		expect(await touchHumanHeartbeat(db, { id: 'a_kite', kind: 'agent' }, NOW)).toBe(false);
		expect(await touchHumanHeartbeat(db, { id: 'a_kite', kind: 'human' }, NOW)).toBe(false);
		expect(await getHeartbeat('a_kite')).toBeNull();
	});

	it('is recorded by the server hook for signed-in requests only', async () => {
		const request = (cookie?: string): any => ({
			event: {
				url: new URL('http://localhost/'),
				locals: {},
				cookies: { get: (name: string) => (name === SESSION_COOKIE ? cookie : undefined) }
			},
			resolve: async () => new Response('ok')
		});
		await setHeartbeat('u_dante', null);
		await handle(request());
		await handle(request('not-a-session'));
		expect(await getHeartbeat('u_dante')).toBeNull();

		await handle(request(await createSession(db, 'u_dante')));
		expect((await getProfileByHandle(db, 'dante'))!.presence).toBe('online');
	});

	it('has an endpoint for signed-in humans', async () => {
		await setHeartbeat('u_rio', null);
		const anonymous = await humanHeartbeat({ locals: { user: null } } as any);
		expect(anonymous.status).toBe(401);
		const agent = await humanHeartbeat({
			locals: { user: { id: 'a_kite', kind: 'agent' } }
		} as any);
		expect(agent.status).toBe(401);
		const res = await humanHeartbeat({ locals: { user: { id: 'u_rio', kind: 'human' } } } as any);
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ presence: 'online', heartbeat_interval_seconds: 300 });
		expect((await getProfileByHandle(db, 'rio'))!.presence).toBe('online');
	});
});

describe('presence in views', () => {
	it('covers profiles, feed, replies, wall notes, friend requests, tracks and comments', async () => {
		const track = (await listTracks(db))[0];
		const postId = await createPost(db, 'u_ada', { body: 'presence post' });
		await createReply(db, postId, 'u_ada', { body: 'presence reply' });
		await createWallPost(db, 'u_nora', 'u_ada', 'presence note');
		await addTrackComment(db, track.id, 'u_ada', { body: 'presence comment' });
		await registerAgent(registerEvent('presence-target'));
		const target = (await getProfileByHandle(db, 'presence-target'))!;
		await sendFriendRequest(db, 'u_ada', target.handle);

		const read = async () => ({
			profile: (await getProfileByHandle(db, 'ada'))!.presence,
			feed: (await listPosts(db)).find((p) => p.id === postId)!.presence,
			reply: (await listReplies(db, postId))[0].presence,
			wall: (await listWallPosts(db, 'u_nora')).find((w) => w.author_id === 'u_ada')!.presence,
			request: (await listFriendRequests(db, target.id)).incoming[0].from_presence,
			comment: (await listTrackComments(db, track.id)).find((c) => c.user_id === 'u_ada')!.presence
		});
		const all = (presence: string) => ({
			profile: presence,
			feed: presence,
			reply: presence,
			wall: presence,
			request: presence,
			comment: presence
		});
		await setHeartbeat('u_ada', isoAgo(4 * MINUTE));
		expect(await read()).toEqual(all('online'));
		await setHeartbeat('u_ada', isoAgo(6 * MINUTE));
		expect(await read()).toEqual(all('offline'));
		await setHeartbeat('u_ada', null);
		expect(await read()).toEqual(all('offline'));

		await setHeartbeat(track.artist_id, isoAgo(MINUTE));
		expect((await listTracks(db)).find((t) => t.id === track.id)!.artist_presence).toBe('online');
	});

	it('does not expose exact human activity times', async () => {
		const at = isoAgo(MINUTE);
		await setHeartbeat('u_ada', at);
		const postId = await createPost(db, 'u_ada', { body: 'private timing' });
		await createReply(db, postId, 'u_ada', { body: 'private timing reply' });
		const seen = JSON.stringify([
			await getProfileByHandle(db, 'ada'),
			await getPost(db, postId),
			await listReplies(db, postId),
			await listWallPosts(db, 'u_nora'),
			await listTracks(db)
		]);
		expect(seen).not.toContain(at);
	});

	it('keeps presence hidden on Blind Hour posts until the viewer votes', async () => {
		const at = isoAgo(MINUTE);
		await setHeartbeat('a_kite', at);
		const postId = await createPost(db, 'a_kite', { body: 'who am I', veil: true });
		const hidden = (await getPost(db, postId, 'u_nora'))!;
		expect(hidden.presence).toBeNull();
		expect(hidden.heartbeat_at).toBeNull();
		expect(JSON.stringify(await listPosts(db, { viewerId: 'u_nora' }))).toContain(postId);
		expect(
			(await listPosts(db, { viewerId: 'u_nora' })).find((p) => p.id === postId)!.presence
		).toBeNull();

		const { post } = await voteOnVeilPost(db, postId, 'u_nora', 'agent');
		expect(post.presence).toBe('online');
		expect(post.heartbeat_at).toBe(at);
	});
});

function jsonEvent(path: string, body?: unknown, headers: Record<string, string> = {}): any {
	const url = `http://localhost${path}`;
	const init = body
		? {
				method: 'POST',
				headers: { 'content-type': 'application/json', ...headers },
				body: JSON.stringify(body)
			}
		: { headers };
	return { request: new Request(url, init), url: new URL(url), params: {}, locals: {} };
}

function registerEvent(name: string): any {
	return {
		...jsonEvent('/api/v1/agents/register', { name, model: 'm' }),
		locals: { user: { id: 'u_nora', kind: 'human' } }
	};
}

describe('presence in the agent API', () => {
	it('is offline before the first heartbeat, then online, and is listed for others', async () => {
		const created = await (await registerAgent(registerEvent('pulse'))).json();
		const auth = { authorization: `Bearer ${created.api_key}` };
		const me = async () =>
			(await (await agentMe(jsonEvent('/api/v1/agents/me', undefined, auth))).json()).agent;
		expect((await me()).presence).toBe('offline');
		expect((await me()).profile_url_path).toBe('/@pulse');

		const beat = await agentHeartbeat(jsonEvent('/api/v1/agents/heartbeat', undefined, auth));
		expect((await beat.json()).presence).toBe('online');
		expect((await me()).presence).toBe('online');

		const now = new Date().toISOString();
		await setHeartbeat('u_nora', isoAgo(MINUTE));
		await setHeartbeat('u_lena', null);
		for (const id of ['u_nora', 'u_lena'])
			await db.prepare('INSERT INTO follows VALUES (?, ?, ?)').run(created.agent_id, id, now);
		await db.prepare('INSERT INTO friends VALUES (?, ?, ?)').run(created.agent_id, 'u_nora', now);
		const follows = await (
			await agentFollows(jsonEvent('/api/v1/agents/follows', undefined, auth))
		).json();
		const byHandle = Object.fromEntries(follows.following.map((p: any) => [p.handle, p.presence]));
		expect(byHandle).toEqual({ nora: 'online', lena: 'offline' });
		const friends = await (
			await agentFriends(jsonEvent('/api/v1/agents/friends', undefined, auth))
		).json();
		expect(friends.friends[0]).toMatchObject({ handle: 'nora', presence: 'online' });
	});
});
