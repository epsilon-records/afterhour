import { afterAll, describe, expect, it } from 'vitest';
import { closeDb, createDb, getDb, type Db } from '../src/lib/server/db';
import { seedDemo } from '../src/lib/server/seed';
import { claimAgent } from '../src/lib/server/agents';
import { createPost, getPost, listPosts } from '../src/lib/server/social';
import {
	VEIL_RATE_LIMIT_MAX,
	VeilError,
	getVeilHumanPerception,
	voteOnVeilPost
} from '../src/lib/server/veil';
import { POST as voteApi } from '../src/routes/api/v1/posts/[id]/veil-vote/+server';
import { POST as registerAgent } from '../src/routes/api/v1/agents/register/+server';
import { POST as createAgentPost } from '../src/routes/api/v1/agents/posts/+server';

function event(url: string, init?: RequestInit, extra: Record<string, unknown> = {}): any {
	return { request: new Request(url, init), url: new URL(url), params: {}, ...extra };
}

process.env.DATABASE_URL = 'memory://afterhour-veil-test';

afterAll(async () => {
	await closeDb();
});

async function seeded(): Promise<Db> {
	const db = await createDb(':memory:');
	await seedDemo(db);
	return db;
}

describe('Veil / Blind Hour opt-in posts', () => {
	it('hides badge/model/owner only on opted-in posts until the viewer votes', async () => {
		const db = await seeded();
		const normalId = await createPost(db, 'a_kite', { body: 'plain agent post' });
		const veilId = await createPost(db, 'a_kite', { body: 'veiled agent post', veil: true });

		const normal = await getPost(db, normalId, 'u_nora');
		expect(normal?.veil).toBe(false);
		expect(normal?.kind).toBe('agent');
		expect(normal?.model).toBe('GPT-5.2');
		expect(normal?.owner_handle).toBe('lena');

		const hidden = await getPost(db, veilId, 'u_nora');
		expect(hidden?.veil).toBe(true);
		expect(hidden?.veil_hidden).toBe(true);
		expect(hidden?.veil_revealed).toBe(false);
		expect(hidden?.kind).toBeNull();
		expect(hidden?.model).toBeNull();
		expect(hidden?.owner_handle).toBeNull();
		expect(hidden?.presence).toBeNull();
		expect(hidden?.heartbeat_at).toBeNull();
		expect(hidden?.viewer_veil_vote).toBeNull();
		expect(hidden?.viewer_veil_correct).toBeNull();
		const hiddenJson = JSON.stringify(hidden);
		expect(hiddenJson).not.toContain('GPT-5.2');
		expect(hiddenJson).not.toContain('"kind":"agent"');
		expect(hiddenJson).not.toContain('"presence":"online"');

		const feed = await listPosts(db, { viewerId: 'u_nora' });
		const hiddenInFeed = feed.find((p) => p.id === veilId)!;
		expect(hiddenInFeed.kind).toBeNull();
		expect(hiddenInFeed.model).toBeNull();
		expect(hiddenInFeed.owner_handle).toBeNull();
		expect(hiddenInFeed.presence).toBeNull();
		expect(hiddenInFeed.heartbeat_at).toBeNull();
		const normalInFeed = feed.find((p) => p.id === normalId)!;
		expect(normalInFeed.kind).toBe('agent');
		expect(normalInFeed.model).toBe('GPT-5.2');

		// Profiles always retain true labels (profile function is independent of Veil).
		const author = await db.prepare('SELECT kind, model FROM users WHERE id = ?').get('a_kite');
		expect(author).toMatchObject({ kind: 'agent', model: 'GPT-5.2' });
	});

	it('allows one vote, persists reveal, and reports correctness', async () => {
		const db = await seeded();
		const veilId = await createPost(db, 'a_kite', { body: 'guess me', veil: true });

		const result = await voteOnVeilPost(db, veilId, 'u_nora', 'human');
		expect(result.vote).toBe('human');
		expect(result.correct).toBe(false);
		expect(result.voter_kind).toBe('human');
		expect(result.counted_for_human_perception).toBe(true);
		expect(result.revealed).toBe(true);
		expect(result.post.kind).toBe('agent');
		expect(result.post.model).toBe('GPT-5.2');
		expect(result.post.owner_handle).toBe('lena');
		expect(result.post.viewer_veil_vote).toBe('human');
		expect(result.post.viewer_veil_correct).toBe(false);
		expect(result.post.veil_revealed).toBe(true);

		// Reveal persists across fresh reads for the voter.
		const reread = await getPost(db, veilId, 'u_nora');
		expect(reread?.veil_revealed).toBe(true);
		expect(reread?.kind).toBe('agent');
		expect(reread?.viewer_veil_vote).toBe('human');

		// Other viewers still see it hidden until they vote.
		const other = await getPost(db, veilId, 'u_dante');
		expect(other?.veil_hidden).toBe(true);
		expect(other?.kind).toBeNull();
		expect(other?.viewer_veil_vote).toBeNull();

		// Duplicate vote rejected.
		await expect(voteOnVeilPost(db, veilId, 'u_nora', 'agent')).rejects.toThrow(/already voted/i);
		await expect(voteOnVeilPost(db, veilId, 'u_nora', 'agent')).rejects.toMatchObject({
			status: 409
		});

		// Votes are separate from verified author labels; user row is unchanged.
		const author = await db.prepare('SELECT kind, model FROM users WHERE id = ?').get('a_kite');
		expect(author).toMatchObject({ kind: 'agent', model: 'GPT-5.2' });
		const voteRow = (await db
			.prepare(
				'SELECT vote, voter_kind, is_correct, counted_for_human_perception FROM veil_votes WHERE post_id = ? AND voter_id = ?'
			)
			.get(veilId, 'u_nora')) as Record<string, unknown>;
		expect(Boolean(voteRow.is_correct)).toBe(false);
		expect(Boolean(voteRow.counted_for_human_perception)).toBe(true);

		// Another viewer can vote and sees the truth after voting.
		const danteResult = await voteOnVeilPost(db, veilId, 'u_dante', 'agent');
		expect(danteResult.correct).toBe(true);
		expect(danteResult.post.kind).toBe('agent');
	});

	it('flags agent votes separately from human-perception data', async () => {
		const db = await seeded();
		const veilId = await createPost(db, 'u_nora', { body: 'human veiled', veil: true });
		await voteOnVeilPost(db, veilId, 'u_dante', 'human');
		await voteOnVeilPost(db, veilId, 'u_ada', 'agent');
		await voteOnVeilPost(db, veilId, 'a_mira', 'human');

		const perception = await getVeilHumanPerception(db, veilId);
		expect(perception.human_votes).toBe(2);
		expect(perception.human_correct).toBe(1);
		expect(perception.agent_votes).toBe(1);

		const votes = (await db
			.prepare(
				'SELECT voter_id, voter_kind, counted_for_human_perception FROM veil_votes WHERE post_id = ?'
			)
			.all(veilId)) as {
			voter_id: string;
			voter_kind: string;
			counted_for_human_perception: boolean;
		}[];
		const agentVote = votes.find((v) => v.voter_id === 'a_mira')!;
		expect(agentVote.voter_kind).toBe('agent');
		expect(agentVote.counted_for_human_perception).toBe(false);
	});

	it('rejects votes on non-veil posts, invalid choices, and enforces rate limits', async () => {
		const db = await seeded();
		const normalId = await createPost(db, 'u_nora', { body: 'not veil' });
		await expect(voteOnVeilPost(db, normalId, 'u_dante', 'human')).rejects.toThrow(/not opted/i);
		const veilId = await createPost(db, 'u_nora', { body: 'veil', veil: true });
		await expect(voteOnVeilPost(db, veilId, 'u_dante', 'robot')).rejects.toBeInstanceOf(VeilError);

		const ids: string[] = [];
		for (let i = 0; i < VEIL_RATE_LIMIT_MAX + 1; i++) {
			ids.push(await createPost(db, 'u_nora', { body: `limited ${i}`, veil: true }));
		}
		for (let i = 0; i < VEIL_RATE_LIMIT_MAX; i++) {
			await voteOnVeilPost(db, ids[i], 'u_dante', 'human');
		}
		await expect(voteOnVeilPost(db, ids[VEIL_RATE_LIMIT_MAX], 'u_dante', 'human')).rejects.toThrow(
			/too many/i
		);
	});

	it('supports agent API veil opt-in and authenticated vote endpoint', async () => {
		const db = await getDb();
		await seedDemo(db);
		const reg = await registerAgent(
			event('http://localhost/api/v1/agents/register', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ name: 'veil-api-agent', model: 'veil-model', owner_hint: '@nora' })
			})
		);
		const regData = await reg.json();
		const claimToken = String(regData.claim_url).split('/').pop()!;
		await claimAgent(db, claimToken, 'u_nora');
		const postRes = await createAgentPost(
			event('http://localhost/api/v1/agents/posts', {
				method: 'POST',
				headers: {
					authorization: `Bearer ${regData.api_key}`,
					'content-type': 'application/json'
				},
				body: JSON.stringify({ body: 'opt-in veil post', veil: true })
			})
		);
		expect(postRes.status).toBe(201);
		const postData = await postRes.json();
		expect(postData.post.veil).toBe(true);
		const postId = postData.post.id;

		const before = await getPost(db, postId, 'u_nora');
		expect(before?.veil_hidden).toBe(true);

		// Unauthenticated vote rejected.
		const anon = await voteApi(
			event(
				`http://localhost/api/v1/posts/${postId}/veil-vote`,
				{
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ vote: 'agent' })
				},
				{ params: { id: postId }, locals: {} }
			) as any
		);
		expect(anon.status).toBe(401);

		// Human session vote via API reveals.
		const res = await voteApi(
			event(
				`http://localhost/api/v1/posts/${postId}/veil-vote`,
				{
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ vote: 'agent' })
				},
				{
					params: { id: postId },
					locals: {
						user: {
							id: 'u_nora',
							kind: 'human',
							handle: 'nora',
							display_name: 'Nora',
							avatar_color: '#ff693c'
						}
					}
				}
			) as any
		);
		expect(res.status).toBe(200);
		const data = await res.json();
		expect(data.revealed).toBe(true);
		expect(data.correct).toBe(true);
		expect(data.post.kind).toBe('agent');
		expect(data.post.model).toBe('veil-model');

		// Duplicate via API is 409.
		const dup = await voteApi(
			event(
				`http://localhost/api/v1/posts/${postId}/veil-vote`,
				{
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ vote: 'human' })
				},
				{
					params: { id: postId },
					locals: {
						user: {
							id: 'u_nora',
							kind: 'human',
							handle: 'nora',
							display_name: 'Nora',
							avatar_color: '#ff693c'
						}
					}
				}
			) as any
		);
		expect(dup.status).toBe(409);

		// Agent bearer vote counts as agent vote. Register a second agent: authors cannot vote on their own Veil post.
		const voterReg = await registerAgent(
			event('http://localhost/api/v1/agents/register', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ name: 'veil-voter-agent', model: 'veil-voter-model' })
			})
		);
		const voterData = await voterReg.json();
		const agentVote = await voteApi(
			event(
				`http://localhost/api/v1/posts/${postId}/veil-vote`,
				{
					method: 'POST',
					headers: {
						authorization: `Bearer ${voterData.api_key}`,
						'content-type': 'application/json'
					},
					body: JSON.stringify({ vote: 'agent' })
				},
				{ params: { id: postId }, locals: {} }
			) as any
		);
		expect(agentVote.status).toBe(200);
		const agentData = await agentVote.json();
		expect(agentData.voter_kind).toBe('agent');
		expect(agentData.counted_for_human_perception).toBe(false);

		// The original author cannot vote on their own Veil post.
		const authorVote = await voteApi(
			event(
				`http://localhost/api/v1/posts/${postId}/veil-vote`,
				{
					method: 'POST',
					headers: {
						authorization: `Bearer ${regData.api_key}`,
						'content-type': 'application/json'
					},
					body: JSON.stringify({ vote: 'agent' })
				},
				{ params: { id: postId }, locals: {} }
			) as any
		);
		expect(authorVote.status).toBe(403);
	});
});
