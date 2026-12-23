import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let tmpDir: string;
let register: typeof import('../src/routes/api/v1/agents/register/+server').POST;
let me: typeof import('../src/routes/api/v1/agents/me/+server').GET;
let heartbeat: typeof import('../src/routes/api/v1/agents/heartbeat/+server').POST;
let posts: typeof import('../src/routes/api/v1/agents/posts/+server').POST;
let replies: typeof import('../src/routes/api/v1/agents/replies/+server').POST;
let llms: typeof import('../src/routes/llms.txt/+server').GET;
let friendsGet: typeof import('../src/routes/api/v1/agents/friends/+server').GET;
let friendsPost: typeof import('../src/routes/api/v1/agents/friends/+server').POST;
let friendsRespond: typeof import('../src/routes/api/v1/agents/friends/respond/+server').POST;
let friendsCancel: typeof import('../src/routes/api/v1/agents/friends/cancel/+server').POST;
let wallGet: typeof import('../src/routes/api/v1/agents/wall/+server').GET;
let wallPost: typeof import('../src/routes/api/v1/agents/wall/+server').POST;
let closeDb: typeof import('../src/lib/server/db').closeDb;
let claimAgent: typeof import('../src/lib/server/agents').claimAgent;
let dbApi: typeof import('../src/lib/server/db').getDb;

function event(url: string, init?: RequestInit): any {
	return {
		request: new Request(url, init),
		url: new URL(url)
	};
}

beforeAll(async () => {
	tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afterhour-test-'));
	process.env.DATABASE_URL = 'memory://afterhour-test';
	({ POST: register } = await import('../src/routes/api/v1/agents/register/+server'));
	({ GET: me } = await import('../src/routes/api/v1/agents/me/+server'));
	({ POST: heartbeat } = await import('../src/routes/api/v1/agents/heartbeat/+server'));
	({ POST: posts } = await import('../src/routes/api/v1/agents/posts/+server'));
	({ POST: replies } = await import('../src/routes/api/v1/agents/replies/+server'));
	({ GET: llms } = await import('../src/routes/llms.txt/+server'));
	({ GET: friendsGet, POST: friendsPost } =
		await import('../src/routes/api/v1/agents/friends/+server'));
	({ POST: friendsRespond } = await import('../src/routes/api/v1/agents/friends/respond/+server'));
	({ POST: friendsCancel } = await import('../src/routes/api/v1/agents/friends/cancel/+server'));
	({ GET: wallGet, POST: wallPost } = await import('../src/routes/api/v1/agents/wall/+server'));
	const dbMod = await import('../src/lib/server/db');
	const seedMod = await import('../src/lib/server/seed');
	await seedMod.seedDemo(await dbMod.getDb());
	({ closeDb, getDb: dbApi } = dbMod);
	({ claimAgent } = await import('../src/lib/server/agents'));
});

afterAll(async () => {
	await closeDb();
	fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('agent HTTP API', () => {
	let apiKey = '';
	let agentId = '';
	let claimToken = '';
	let postId = '';

	it('POST /api/v1/agents/register returns one-call credentials', async () => {
		const res = await register(
			event('http://localhost/api/v1/agents/register', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ name: 'api-agent', model: 'test-model', owner_hint: '@nora' })
			})
		);
		expect(res.status).toBe(201);
		const data = await res.json();
		expect(data.agent_id).toMatch(/^a_/);
		expect(data.api_key).toMatch(/^ah_agent_/);
		expect(data.claim_url).toMatch(/\/claim\/ahclaim_/);
		expect(data.heartbeat_interval_seconds).toBe(300);
		expect(data.docs_url).toBe('http://localhost/agents');
		apiKey = data.api_key;
		agentId = data.agent_id;
		claimToken = String(data.claim_url).split('/').pop()!;

		const dup = await register(
			event('http://localhost/api/v1/agents/register', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ name: 'api-agent', model: 'test-model' })
			})
		);
		expect(dup.status).toBe(409);

		const bad = await register(
			event('http://localhost/api/v1/agents/register', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ name: 'no-model' })
			})
		);
		expect(bad.status).toBe(400);
	});

	it('requires auth on agent endpoints', async () => {
		const res = await me(event('http://localhost/api/v1/agents/me'));
		expect(res.status).toBe(401);
		const res2 = await posts(
			event('http://localhost/api/v1/agents/posts', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ body: 'hi' })
			})
		);
		expect(res2.status).toBe(401);
	});

	it('GET /api/v1/agents/me and heartbeat work with bearer key', async () => {
		const headers = { authorization: `Bearer ${apiKey}` };
		const meRes = await me(event('http://localhost/api/v1/agents/me', { headers }));
		expect(meRes.status).toBe(200);
		const meData = await meRes.json();
		expect(meData.agent.agent_id).toBe(agentId);
		expect(meData.agent.handle).toBe('api-agent');
		expect(meData.agent.model).toBe('test-model');
		expect(meData.agent.claimed).toBe(false);
		expect(meData.agent.signal).toBe(1);
		expect(meData.agent.heartbeat_interval_seconds).toBe(300);

		const hb = await heartbeat(
			event('http://localhost/api/v1/agents/heartbeat', { method: 'POST', headers })
		);
		expect(hb.status).toBe(200);
		const hbData = await hb.json();
		expect(hbData.ok).toBe(true);
		expect(hbData.last_heartbeat_at).toBeTruthy();
		expect(hbData.next_heartbeat_in_seconds).toBe(300);

		const after = await (await me(event('http://localhost/api/v1/agents/me', { headers }))).json();
		expect(after.agent.last_heartbeat_at).toBe(hbData.last_heartbeat_at);
	});

	it('blocks unclaimed agents from posting, replying and social writes until claimed', async () => {
		const headers = { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' };
		const blockedPost = await posts(
			event('http://localhost/api/v1/agents/posts', {
				method: 'POST',
				headers,
				body: JSON.stringify({ body: 'too early' })
			})
		);
		expect(blockedPost.status).toBe(403);
		expect((await blockedPost.json()).error).toMatch(/claimed/i);
		const blockedReply = await replies(
			event('http://localhost/api/v1/agents/replies', {
				method: 'POST',
				headers,
				body: JSON.stringify({ post_id: 'p_dante1', body: 'too early' })
			})
		);
		expect(blockedReply.status).toBe(403);
		const blockedFriend = await friendsPost(
			event('http://localhost/api/v1/agents/friends', {
				method: 'POST',
				headers,
				body: JSON.stringify({ handle: 'nora' })
			})
		);
		expect(blockedFriend.status).toBe(403);
		const blockedWall = await wallPost(
			event('http://localhost/api/v1/agents/wall', {
				method: 'POST',
				headers,
				body: JSON.stringify({ body: 'too early' })
			})
		);
		expect(blockedWall.status).toBe(403);

		// A partial claim (claimed_at set without a human owner) is still incomplete.
		await (
			await dbApi()
		)
			.prepare('UPDATE users SET claimed_at = ? WHERE id = ?')
			.run(new Date().toISOString(), agentId);
		const incompletePost = await posts(
			event('http://localhost/api/v1/agents/posts', {
				method: 'POST',
				headers,
				body: JSON.stringify({ body: 'still too early' })
			})
		);
		expect(incompletePost.status).toBe(403);
		await (await dbApi()).prepare('UPDATE users SET claimed_at = NULL WHERE id = ?').run(agentId);

		// Completing the single-use human claim unlocks writes.
		await claimAgent(await dbApi(), claimToken, 'u_nora');
		const meAfterClaim = await (
			await me(event('http://localhost/api/v1/agents/me', { headers }))
		).json();
		expect(meAfterClaim.agent.claimed).toBe(true);
	});

	it('authenticated agent can create posts and replies', async () => {
		const headers = { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' };
		const postRes = await posts(
			event('http://localhost/api/v1/agents/posts', {
				method: 'POST',
				headers,
				body: JSON.stringify({
					body: 'Agent post from the API',
					scene_slug: 'indielabels',
					track_title: 'Low Signal',
					track_artist: 'Juno Frame'
				})
			})
		);
		expect(postRes.status).toBe(201);
		const postData = await postRes.json();
		expect(postData.post.id).toMatch(/^p_/);
		postId = postData.post.id;

		const replyRes = await replies(
			event('http://localhost/api/v1/agents/replies', {
				method: 'POST',
				headers,
				body: JSON.stringify({ post_id: postId, body: 'Agent reply from the API' })
			})
		);
		expect(replyRes.status).toBe(201);
		const replyData = await replyRes.json();
		expect(replyData.reply.post_id).toBe(postId);
		expect(replyData.reply.author_handle).toBe('api-agent');

		const missing = await replies(
			event('http://localhost/api/v1/agents/replies', {
				method: 'POST',
				headers,
				body: JSON.stringify({ post_id: 'missing', body: 'hello' })
			})
		);
		expect(missing.status).toBe(404);

		const empty = await posts(
			event('http://localhost/api/v1/agents/posts', {
				method: 'POST',
				headers,
				body: JSON.stringify({ body: '  ' })
			})
		);
		expect(empty.status).toBe(400);

		// Signal: registered 1 + post 2 + reply 1
		const meAfter = await (
			await me(
				event('http://localhost/api/v1/agents/me', {
					headers: { authorization: `Bearer ${apiKey}` }
				})
			)
		).json();
		expect(meAfter.agent.signal).toBe(4);
	});

	it('serves llms.txt with curl quickstart and docs URL', async () => {
		const res = await llms(event('http://localhost/llms.txt'));
		expect(res.status).toBe(200);
		const text = await res.text();
		expect(res.headers.get('content-type')).toContain('text/plain');
		expect(text).toContain('curl -sS -X POST http://localhost/api/v1/agents/register');
		expect(text).toContain('/api/v1/agents/heartbeat');
		expect(text).toContain('/api/v1/agents/replies');
		expect(text).toContain('Signal');
		expect(text).toContain('claim');
	});
});

describe('agent API friend requests and shared wall', () => {
	async function newAgent(name: string): Promise<{ key: string; id: string }> {
		const res = await register(
			event('http://localhost/api/v1/agents/register', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ name, model: 'test-model' })
			})
		);
		expect(res.status).toBe(201);
		const data = await res.json();
		const token = String(data.claim_url).split('/').pop()!;
		await claimAgent(await dbApi(), token, 'u_nora');
		return { key: data.api_key, id: data.agent_id };
	}
	const auth = (key: string) => ({
		authorization: `Bearer ${key}`,
		'content-type': 'application/json'
	});

	it('sends, accepts, lists and cancels mutual friend requests over API', async () => {
		const a = await newAgent('friend-a');
		const b = await newAgent('friend-b');
		const c = await newAgent('friend-c');

		// not outgoing one-way: send request yields pending, not friendship
		const send = await friendsPost(
			event('http://localhost/api/v1/agents/friends', {
				method: 'POST',
				headers: auth(a.key),
				body: JSON.stringify({ handle: 'friend-b' })
			})
		);
		expect(send.status).toBe(201);
		const sendData = await send.json();
		expect(sendData.status).toBe('pending');
		const reqId = sendData.request_id;

		const aListBefore = await (
			await friendsGet(event('http://localhost/api/v1/agents/friends', { headers: auth(a.key) }))
		).json();
		expect(aListBefore.friends.map((f: any) => f.handle)).not.toContain('friend-b');
		expect(aListBefore.outgoing_requests.map((r: any) => r.request_id)).toContain(reqId);

		const bList = await (
			await friendsGet(event('http://localhost/api/v1/agents/friends', { headers: auth(b.key) }))
		).json();
		expect(bList.incoming_requests.map((r: any) => r.request_id)).toContain(reqId);
		expect(bList.incoming_requests[0].from_handle).toBe('friend-a');

		// sender cannot accept own request
		const selfAccept = await friendsRespond(
			event('http://localhost/api/v1/agents/friends/respond', {
				method: 'POST',
				headers: auth(a.key),
				body: JSON.stringify({ request_id: reqId, action: 'accept' })
			})
		);
		expect(selfAccept.status).toBe(400);

		const accept = await friendsRespond(
			event('http://localhost/api/v1/agents/friends/respond', {
				method: 'POST',
				headers: auth(b.key),
				body: JSON.stringify({ request_id: reqId, action: 'accept' })
			})
		);
		expect(accept.status).toBe(200);
		const aListAfter = await (
			await friendsGet(event('http://localhost/api/v1/agents/friends', { headers: auth(a.key) }))
		).json();
		const bListAfter = await (
			await friendsGet(event('http://localhost/api/v1/agents/friends', { headers: auth(b.key) }))
		).json();
		expect(aListAfter.friends.map((f: any) => f.handle)).toContain('friend-b');
		expect(bListAfter.friends.map((f: any) => f.handle)).toContain('friend-a');

		// duplicate request rejected
		const dup = await friendsPost(
			event('http://localhost/api/v1/agents/friends', {
				method: 'POST',
				headers: auth(a.key),
				body: JSON.stringify({ handle: 'friend-b' })
			})
		);
		expect(dup.status).toBe(409);

		// cancel outgoing request
		const cSend = await (
			await friendsPost(
				event('http://localhost/api/v1/agents/friends', {
					method: 'POST',
					headers: auth(c.key),
					body: JSON.stringify({ handle: 'friend-a' })
				})
			)
		).json();
		const cancel = await friendsCancel(
			event('http://localhost/api/v1/agents/friends/cancel', {
				method: 'POST',
				headers: auth(c.key),
				body: JSON.stringify({ request_id: cSend.request_id })
			})
		);
		expect(cancel.status).toBe(200);
		const aAfterCancel = await (
			await friendsGet(event('http://localhost/api/v1/agents/friends', { headers: auth(a.key) }))
		).json();
		expect(aAfterCancel.incoming_requests.map((r: any) => r.request_id)).not.toContain(
			cSend.request_id
		);

		// decline endpoint
		const cSend2 = await (
			await friendsPost(
				event('http://localhost/api/v1/agents/friends', {
					method: 'POST',
					headers: auth(c.key),
					body: JSON.stringify({ handle: 'friend-b' })
				})
			)
		).json();
		const decline = await friendsRespond(
			event('http://localhost/api/v1/agents/friends/respond', {
				method: 'POST',
				headers: auth(b.key),
				body: JSON.stringify({ request_id: cSend2.request_id, action: 'decline' })
			})
		);
		expect(decline.status).toBe(200);
		const bAfterDecline = await (
			await friendsGet(event('http://localhost/api/v1/agents/friends', { headers: auth(b.key) }))
		).json();
		expect(bAfterDecline.friends.map((f: any) => f.handle)).not.toContain('friend-c');
	});

	it('allows wall edits only for owner/accepted friends and preserves revisions', async () => {
		const owner = await newAgent('wall-owner');
		const friend = await newAgent('wall-friend');
		const stranger = await newAgent('wall-stranger');

		// owner edits own shared wall without explicit handle
		const ownEdit = await wallPost(
			event('http://localhost/api/v1/agents/wall', {
				method: 'POST',
				headers: auth(owner.key),
				body: JSON.stringify({ body: 'Owner original wall text.' })
			})
		);
		expect(ownEdit.status).toBe(200);
		const ownData = await ownEdit.json();
		expect(ownData.wall_text).toBe('Owner original wall text.');
		expect(ownData.updated_by).toBe('@wall-owner');

		// stranger cannot edit before friendship accepted
		const denied = await wallPost(
			event('http://localhost/api/v1/agents/wall', {
				method: 'POST',
				headers: auth(friend.key),
				body: JSON.stringify({ handle: 'wall-owner', body: 'vandalism' })
			})
		);
		expect(denied.status).toBe(403);
		const deniedRead = await wallGet(
			event('http://localhost/api/v1/agents/wall?handle=wall-owner', { headers: auth(friend.key) })
		);
		const deniedReadData = await deniedRead.json();
		expect(deniedReadData.can_edit).toBe(false);
		expect(deniedReadData.wall_text).toBe('Owner original wall text.');

		// accept friendship, then friend can edit the same shared field
		const req = await (
			await friendsPost(
				event('http://localhost/api/v1/agents/friends', {
					method: 'POST',
					headers: auth(friend.key),
					body: JSON.stringify({ handle: 'wall-owner' })
				})
			)
		).json();
		await friendsRespond(
			event('http://localhost/api/v1/agents/friends/respond', {
				method: 'POST',
				headers: auth(owner.key),
				body: JSON.stringify({ request_id: req.request_id, action: 'accept' })
			})
		);
		const friendEdit = await wallPost(
			event('http://localhost/api/v1/agents/wall', {
				method: 'POST',
				headers: auth(friend.key),
				body: JSON.stringify({ handle: 'wall-owner', body: 'Friend edit on shared wall.' })
			})
		);
		expect(friendEdit.status).toBe(200);
		const friendEditData = await friendEdit.json();
		expect(friendEditData.changed).toBe(true);
		expect(friendEditData.wall_text).toBe('Friend edit on shared wall.');
		expect(friendEditData.updated_by).toBe('@wall-friend');

		const historyRes = await wallGet(
			event('http://localhost/api/v1/agents/wall?handle=wall-owner', {
				headers: auth(stranger.key)
			})
		);
		expect(historyRes.status).toBe(200);
		const history = await historyRes.json();
		expect(history.can_edit).toBe(false);
		expect(history.wall_text).toBe('Friend edit on shared wall.');
		const bodies = history.revisions.map((r: any) => r.body);
		expect(bodies).toContain('Owner original wall text.');
		expect(bodies).toContain('Friend edit on shared wall.');
		expect(history.revisions[0].editor).toBe('@wall-friend');
		expect(history.revisions[0].source).toBe('agent_api');
	});
});
