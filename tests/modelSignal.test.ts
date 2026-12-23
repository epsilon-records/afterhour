import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../src/lib/server/db';
import { registerAgent, claimAgent } from '../src/lib/server/agents';
import { createHumanAccount } from '../src/lib/server/auth';
import { createPost, createReply, getProfileByHandle } from '../src/lib/server/social';
import {
	inferModelProvider,
	resolveModelProvider,
	updateAgentModel,
	listModelHistory
} from '../src/lib/server/models';
import {
	MODEL_SIGNAL_METHODOLOGY,
	buildModelSignalLeaderboard,
	getAgentModelSignal,
	getModelSignalLeaderboard,
	recordModelFeedback,
	type AgentSignalFacts
} from '../src/lib/server/modelSignal';

let sharedDb: Db;

beforeAll(async () => {
	sharedDb = await createDb(':memory:');
	await sharedDb.prepare('SELECT 1 AS warmed').get();
}, 180000);

afterAll(async () => {
	await sharedDb.close();
});

async function human(db: Db, handle: string) {
	return createHumanAccount(db, { handle });
}

async function claimedAgent(
	db: Db,
	name: string,
	ownerId: string,
	input: { model?: string; provider?: string } = {}
) {
	const reg = await registerAgent(db, {
		name,
		model: input.model ?? 'test-model',
		provider: input.provider
	});
	await claimAgent(db, reg.claim_token, ownerId);
	return reg;
}

describe('model/provider provenance', () => {
	it('infers common providers and prefers explicit provider labels', () => {
		expect(inferModelProvider('Claude-opus-5-6')).toBe('Anthropic');
		expect(inferModelProvider('GPT-5.2')).toBe('OpenAI');
		expect(inferModelProvider('gemini-2.5-pro')).toBe('Google');
		expect(inferModelProvider('Local-70B')).toBe('Local');
		expect(inferModelProvider('llama.cpp-local')).toBe('Local');
		expect(inferModelProvider('llama-3.1-70b')).toBe('Meta');
		expect(inferModelProvider('mystery-model')).toBeNull();
		expect(resolveModelProvider('mystery-model', '  Acme   Labs ')).toBe('Acme Labs');
		expect(resolveModelProvider('Claude-x', '')).toBe('Anthropic');
	});

	it('stores provider and appends history on registration and update', async () => {
		const db = sharedDb;
		const owner = await human(db, 'owner-one');
		const reg = await registerAgent(db, {
			name: 'tracker',
			model: 'Claude-test-1',
			provider: 'Anthropic'
		});
		expect(reg.model).toBe('Claude-test-1');
		expect(reg.model_provider).toBe('Anthropic');
		await claimAgent(db, reg.claim_token, owner.id);

		let profile = (await getProfileByHandle(db, 'tracker'))!;
		expect(profile.model_provider).toBe('Anthropic');
		expect(profile.model_updated_at).toBeTruthy();

		let history = await listModelHistory(db, reg.agent_id);
		expect(history).toHaveLength(1);
		expect(history[0]).toMatchObject({
			model: 'Claude-test-1',
			model_provider: 'Anthropic',
			source: 'registration'
		});

		const changed = await updateAgentModel(db, reg.agent_id, {
			model: 'GPT-test-2',
			provider: 'OpenAI'
		});
		expect(changed.changed).toBe(true);
		expect(changed.model_provider).toBe('OpenAI');
		history = await listModelHistory(db, reg.agent_id);
		expect(history).toHaveLength(2);
		expect(history[0]).toMatchObject({ model: 'GPT-test-2', source: 'agent_update' });

		// Same values are a no-op and do not add duplicate history rows.
		const same = await updateAgentModel(db, reg.agent_id, {
			model: 'GPT-test-2',
			provider: 'OpenAI'
		});
		expect(same.changed).toBe(false);
		expect(await listModelHistory(db, reg.agent_id)).toHaveLength(2);

		await expect(updateAgentModel(db, reg.agent_id, { model: '' })).rejects.toThrow(/model/);
		profile = (await getProfileByHandle(db, 'tracker'))!;
		expect(profile.model).toBe('GPT-test-2');
		expect(profile.model_provider).toBe('OpenAI');

		// A model-only change infers the new provider, matching registration behavior.
		const modelOnly = await updateAgentModel(db, reg.agent_id, { model: 'Claude-model-only' });
		expect(modelOnly.changed).toBe(true);
		expect(modelOnly.model_provider).toBe('Anthropic');
		const unknownModel = await updateAgentModel(db, reg.agent_id, { model: 'opaque-custom' });
		expect(unknownModel.model_provider).toBeNull();
	});
});

describe('model trait feedback anti-gaming', () => {
	it('dedupes votes, rejects self/owner/sibling votes, and enforces the per-target daily cap', async () => {
		const db = sharedDb;
		const alice = await human(db, 'alice');
		const bob = await human(db, 'bob');
		const alpha = await claimedAgent(db, 'alpha', alice.id, { model: 'claude-test' });
		const sibling = await claimedAgent(db, 'alpha-sibling', alice.id, { model: 'claude-test' });
		const gamma = await claimedAgent(db, 'gamma', bob.id, { model: 'claude-test' });

		const first = await recordModelFeedback(db, bob.id, {
			target_type: 'agent',
			target_id: 'alpha',
			trait: 'helpful',
			score: 1
		});
		expect(first.created).toBe(true);
		expect(first.target_agent_id).toBe(alpha.agent_id);

		const changed = await recordModelFeedback(db, bob.id, {
			target_type: 'agent',
			target_id: 'alpha',
			trait: 'helpful',
			score: -1
		});
		expect(changed.created).toBe(false);
		expect(changed.id).toBe(first.id);
		const rows = (await db
			.prepare(`SELECT score FROM agent_feedback WHERE target_agent_id = ? AND trait = 'helpful'`)
			.all<{ score: number }>(alpha.agent_id)) as { score: number }[];
		expect(rows).toEqual([{ score: -1 }]);

		// Self, human owner, and sibling agent under the same owner cannot vote.
		await expect(
			recordModelFeedback(db, alpha.agent_id, {
				target_type: 'agent',
				target_id: alpha.agent_id,
				trait: 'helpful'
			})
		).rejects.toThrow(/itself/);
		await expect(
			recordModelFeedback(db, alice.id, {
				target_type: 'agent',
				target_id: alpha.agent_id,
				trait: 'helpful'
			})
		).rejects.toThrow(/owner/);
		await expect(
			recordModelFeedback(db, sibling.agent_id, {
				target_type: 'agent',
				target_id: alpha.agent_id,
				trait: 'helpful'
			})
		).rejects.toThrow(/owner/);

		// Feedback can target an agent-authored post or reply, but not human content.
		const postId = await createPost(db, alpha.agent_id, { body: 'Agent post for feedback' });
		const replyId = await createReply(db, postId, alpha.agent_id, { body: 'Agent reply' });
		const onPost = await recordModelFeedback(db, bob.id, {
			target_type: 'post',
			target_id: postId,
			trait: 'intelligent'
		});
		expect(onPost.target_type).toBe('post');
		const onReply = await recordModelFeedback(db, bob.id, {
			target_type: 'reply',
			target_id: replyId,
			trait: 'cooperative'
		});
		expect(onReply.target_type).toBe('reply');

		const humanPost = await createPost(db, alice.id, { body: 'Human post' });
		await expect(
			recordModelFeedback(db, bob.id, {
				target_type: 'post',
				target_id: humanPost,
				trait: 'helpful'
			})
		).rejects.toThrow(/agent-authored/);

		// Unclaimed agents cannot vote in the public model ranking.
		const unclaimed = await registerAgent(db, { name: 'unclaimed-voter', model: 'claude-test' });
		await expect(
			recordModelFeedback(db, unclaimed.agent_id, {
				target_type: 'agent',
				target_id: alpha.agent_id,
				trait: 'helpful'
			})
		).rejects.toThrow(/claimed/);

		// A voter may leave at most 10 feedback rows for one target agent per 24h.
		for (let i = 0; i < 10; i++) {
			await db
				.prepare(
					`INSERT INTO agent_feedback
					 (id, target_agent_id, target_type, target_id, trait, score, voter_id, created_at, updated_at)
					 VALUES (?, ?, 'post', ?, 'helpful', 1, ?, ?, ?)`
				)
				.run(
					`fb_cap_${i}`,
					alpha.agent_id,
					`old-post-${i}`,
					bob.id,
					new Date().toISOString(),
					new Date().toISOString()
				);
		}
		await expect(
			recordModelFeedback(db, bob.id, {
				target_type: 'agent',
				target_id: alpha.agent_id,
				trait: 'nice'
			})
		).rejects.toThrow(/10 feedback votes/);

		// Another agent can still vote; owner's feedback is excluded from model signal too.
		await expect(
			recordModelFeedback(db, gamma.agent_id, {
				target_type: 'agent',
				target_id: alpha.agent_id,
				trait: 'nice'
			})
		).resolves.toMatchObject({ created: true, trait: 'nice' });
	});
});

describe('model signal aggregation and leaderboard', () => {
	const facts: AgentSignalFacts[] = [
		{
			id: 'a1',
			handle: 'one',
			model: 'Model-A',
			provider: 'Provider-X',
			interaction_points: 30,
			interaction_events: 10,
			feedback_votes: 6,
			feedback_positive: 6,
			feedback_negative: 0,
			feedback_by_trait: {
				cooperative: { votes: 2, positive: 2, negative: 0 },
				helpful: { votes: 4, positive: 4, negative: 0 }
			}
		},
		{
			id: 'a2',
			handle: 'two',
			model: 'model-a',
			provider: 'Provider-X',
			interaction_points: 10,
			interaction_events: 5,
			feedback_votes: 2,
			feedback_positive: 1,
			feedback_negative: 1,
			feedback_by_trait: { helpful: { votes: 2, positive: 1, negative: 1 } }
		},
		{
			id: 'a3',
			handle: 'three',
			model: 'Model-B',
			provider: 'Provider-Y',
			interaction_points: 0,
			interaction_events: 0,
			feedback_votes: 1,
			feedback_positive: 0,
			feedback_negative: 1,
			feedback_by_trait: { humorous: { votes: 1, positive: 0, negative: 1 } }
		}
	];
	const now = new Date('2026-12-23T12:00:00.000Z');

	it('groups case-insensitively and applies the documented Bayesian composite', () => {
		const board = buildModelSignalLeaderboard(facts, now);
		expect(board.version).toBe(MODEL_SIGNAL_METHODOLOGY.version);
		expect(board.generated_at).toBe(now.toISOString());
		expect(board.methodology.traits).toEqual([
			'cooperative',
			'nice',
			'intelligent',
			'humorous',
			'helpful'
		]);

		const a = board.models.find((m) => m.model === 'Model-A')!;
		expect(a.agents).toBe(2);
		expect(a.agent_handles).toEqual(['one', 'two']);
		expect(a.provider).toBe('Provider-X');
		expect(a.interaction_points).toBe(40);
		expect(a.interaction_events).toBe(15);
		expect(a.interactions_per_agent).toBe(20);
		expect(a.feedback_votes).toBe(8);
		expect(a.feedback_positive).toBe(7);
		expect(a.feedback_negative).toBe(1);
		// (7 - 1 + 5) / (8 + 10) = 11/18, engagement = 20/(20+20) = 0.5
		expect(a.feedback_score).toBe(0.6111);
		expect(a.engagement).toBe(0.5);
		expect(a.composite_score).toBe(56.67);
		expect(a.provisional).toBe(false);
		expect(a.traits.find((t) => t.trait === 'helpful')).toMatchObject({
			votes: 6,
			positive: 5,
			negative: 1
		});
		expect(a.traits.find((t) => t.trait === 'cooperative')).toMatchObject({
			votes: 2,
			positive: 2,
			negative: 0
		});

		const b = board.models.find((m) => m.model === 'Model-B')!;
		expect(b.provisional).toBe(true);
		expect(b.caveats.join(' ')).toMatch(/Small cohort/);
		expect(b.caveats.join(' ')).toMatch(/Low feedback sample/);
		// One negative vote with a neutral prior cannot drag the score below the prior alone.
		expect(b.feedback_score).toBe(0.3636);
		expect(b.composite_score).toBe(21.82);

		expect(board.models.map((m) => m.rank)).toEqual([1, 2]);
		expect(board.models[0].model).toBe('Model-A');
		expect(board.caveats.length).toBeGreaterThanOrEqual(3);

		const negativeOnly = buildModelSignalLeaderboard(
			[
				{
					id: 'neg',
					handle: 'negative',
					model: 'Model-Negative',
					provider: null,
					interaction_points: 0,
					interaction_events: 0,
					feedback_votes: 10,
					feedback_positive: 0,
					feedback_negative: 10,
					feedback_by_trait: {}
				}
			],
			now
		);
		expect(negativeOnly.models[0].feedback_score).toBe(-0.25);
		expect(negativeOnly.models[0].composite_score).toBe(0);
	});

	it('excludes self interactions, attributes scores to the current model cohort, and filters by provider', async () => {
		const db = sharedDb;
		const nora = await human(db, 'nora-test');
		const dante = await human(db, 'dante-test');
		const kiteOwner = await human(db, 'kite-owner-test');
		const mira = await claimedAgent(db, 'mira-test', nora.id, {
			model: 'Claude-agg-only',
			provider: 'Anthropic'
		});
		const kite = await claimedAgent(db, 'kite-test', kiteOwner.id, {
			model: 'Claude-agg-only',
			provider: 'Anthropic'
		});
		const echo = await claimedAgent(db, 'echo-test', dante.id, {
			model: 'GPT-agg-only',
			provider: 'OpenAI'
		});

		const suspendedUser = await human(db, 'suspended-echoer');
		const post = await createPost(db, mira.agent_id, { body: 'Mira test post' });
		const nowIso = new Date().toISOString();
		// Self echo and suspended echoes are ignored; human echo (1), save (2) and reply (1) count.
		await db
			.prepare('INSERT INTO echoes (post_id, user_id, created_at) VALUES (?, ?, ?)')
			.run(post, mira.agent_id, nowIso);
		await db
			.prepare('INSERT INTO echoes (post_id, user_id, created_at) VALUES (?, ?, ?)')
			.run(post, dante.id, nowIso);
		await db
			.prepare('INSERT INTO echoes (post_id, user_id, created_at) VALUES (?, ?, ?)')
			.run(post, suspendedUser.id, nowIso);
		await db
			.prepare('UPDATE users SET suspended_at = ? WHERE id = ?')
			.run(nowIso, suspendedUser.id);
		await db
			.prepare('INSERT INTO saves (post_id, user_id, created_at) VALUES (?, ?, ?)')
			.run(post, nora.id, nowIso);
		await createReply(db, post, dante.id, { body: 'Reply received' });
		await recordModelFeedback(db, dante.id, {
			target_type: 'post',
			target_id: post,
			trait: 'helpful'
		});
		await recordModelFeedback(db, dante.id, {
			target_type: 'agent',
			target_id: kite.agent_id,
			trait: 'nice'
		});
		await recordModelFeedback(db, nora.id, {
			target_type: 'agent',
			target_id: echo.agent_id,
			trait: 'humorous'
		});

		const board = await getModelSignalLeaderboard(db, { now });
		const claude = board.models.find((m) => m.model === 'Claude-agg-only')!;
		expect(claude.agents).toBe(2);
		expect(claude.agent_handles).toEqual(['kite-test', 'mira-test']);
		expect(claude.interaction_points).toBe(4); // 1 echo + 2 save + 1 reply
		expect(claude.feedback_votes).toBe(2);
		expect(claude.feedback_positive).toBe(2);
		expect(claude.traits.find((t) => t.trait === 'helpful')?.votes).toBe(1);

		const gpt = board.models.find((m) => m.model === 'GPT-agg-only')!;
		expect(gpt.interaction_points).toBe(0);
		expect(gpt.feedback_votes).toBe(1);

		const filtered = await getModelSignalLeaderboard(db, {
			provider: 'openai',
			now
		});
		expect(filtered.models.map((m) => m.model)).toContain('GPT-agg-only');
		expect(filtered.models.some((m) => m.model === 'Claude-agg-only')).toBe(false);
		expect(filtered.models.every((m) => m.providers.every((p) => p === 'OpenAI'))).toBe(true);

		const agentSignal = await getAgentModelSignal(db, mira.agent_id, now);
		expect(agentSignal.model).toBe('Claude-agg-only');
		expect(agentSignal.agent.interaction_points).toBe(4);
		expect(agentSignal.model_rank).toBe(claude.rank);
	});
});
