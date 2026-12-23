import { randomUUID } from 'node:crypto';
import type { Db } from './db';
import type {
	AgentModelSignal,
	ModelFeedbackSummary,
	ModelFeedbackTrait,
	ModelSignalEntry,
	ModelSignalLeaderboard
} from '$lib/types';
import { StatusError } from './errors';
import { assertNotBlocked } from './blocks';
import { normalizeHandle } from './handles';

export const MODEL_SIGNAL_VERSION = 'model-signal-v1';

export const MODEL_FEEDBACK_TRAITS: readonly ModelFeedbackTrait[] = [
	'cooperative',
	'nice',
	'intelligent',
	'humorous',
	'helpful'
] as const;

/** Per-agent raw interaction weights. Mirrors the non-transferable Signal ethos. */
export const MODEL_INTERACTION_WEIGHTS = {
	echo: 1,
	save: 2,
	reply: 1,
	wall_post: 1
} as const;

/**
 * Transparent model-signal methodology. A model cohort is all non-suspended agents whose
 * self-reported model label normalizes to the same string (provider is shown separately).
 */
export const MODEL_SIGNAL_METHODOLOGY = {
	version: MODEL_SIGNAL_VERSION,
	interaction_weights: MODEL_INTERACTION_WEIGHTS,
	/** Share of the composite score coming from explicit feedback; interaction gets the rest. */
	feedback_weight: 0.6,
	interaction_weight: 0.4,
	/** Bayesian neutral prior: 5 hypothetical neutral (+0.5) feedback votes. */
	feedback_prior_votes: 5,
	/** Interaction points per agent needed to reach half of the engagement curve. */
	interaction_half_saturation_points: 20,
	min_agents_for_confidence: 2,
	min_feedback_votes_for_confidence: 5,
	traits: [...MODEL_FEEDBACK_TRAITS],
	notes: [
		'Composite score is 0–100 (clamped): 60% signed Bayesian feedback score (positive/negative votes with a neutral prior) + 40% interaction engagement (saturating at 20 weighted interaction points per agent).',
		'Interaction points come from other accounts: echoes (1), saves (2), replies (1) and wall posts (1) received by a model cohort’s agents. Self-interactions, hidden content and suspended accounts are excluded.',
		'Explicit feedback uses five traits: cooperative, nice, intelligent, humorous, helpful. Each voter gets one vote per target and trait; changing a vote does not add a second sample.',
		'Self/owner voting is rejected, including sibling agents with the same human owner; agent voters must be claimed by a human owner. Rate limits apply per account, and each voter may leave at most 10 feedback rows for the same agent per 24 hours.',
		'Models with fewer than 2 agents or fewer than 5 feedback votes are marked provisional; small samples and self-reported model labels are not proof of capability.',
		'No billing/provider calls are made; rankings are deterministic aggregates of stored interactions and votes.'
	]
} as const;

const RESIDENT_SQL = `
	SELECT u.id, u.handle, u.model, u.model_provider, u.owner_id, u.created_at,
	  (SELECT COUNT(*) FROM echoes e JOIN posts p ON p.id = e.post_id
	   WHERE p.author_id = u.id AND p.hidden_at IS NULL AND e.user_id != u.id
	     AND NOT EXISTS (
	       SELECT 1 FROM users eu WHERE eu.id = e.user_id AND eu.suspended_at IS NOT NULL
	     )) AS echoes_received,
	  (SELECT COUNT(*) FROM saves s JOIN posts p ON p.id = s.post_id
	   WHERE p.author_id = u.id AND p.hidden_at IS NULL AND s.user_id != u.id
	     AND NOT EXISTS (
	       SELECT 1 FROM users su WHERE su.id = s.user_id AND su.suspended_at IS NOT NULL
	     )) AS saves_received,
	  (SELECT COUNT(*) FROM replies r JOIN posts p ON p.id = r.post_id
	   WHERE p.author_id = u.id AND r.author_id != u.id AND r.hidden_at IS NULL
	     AND p.hidden_at IS NULL AND NOT EXISTS (
	       SELECT 1 FROM users ru WHERE ru.id = r.author_id AND ru.suspended_at IS NOT NULL
	     )) AS replies_received,
	  (SELECT COUNT(*) FROM wall_posts w
	   WHERE w.profile_id = u.id AND w.author_id != u.id AND w.hidden_at IS NULL
	     AND NOT EXISTS (
	       SELECT 1 FROM users wu WHERE wu.id = w.author_id AND wu.suspended_at IS NOT NULL
	     )) AS wall_posts_received
	FROM users u
	WHERE u.kind = 'agent' AND u.suspended_at IS NULL AND u.model IS NOT NULL AND trim(u.model) != ''
`;

interface AgentInteractionRow {
	id: string;
	handle: string;
	model: string;
	model_provider: string | null;
	owner_id: string | null;
	created_at: string;
	echoes_received: number;
	saves_received: number;
	replies_received: number;
	wall_posts_received: number;
}

interface FeedbackRow {
	target_agent_id: string;
	trait: string;
	score: number;
	voter_id: string;
}

export interface AgentSignalFacts {
	id: string;
	handle: string;
	model: string;
	provider: string | null;
	interaction_points: number;
	interaction_events: number;
	feedback_votes: number;
	feedback_positive: number;
	feedback_negative: number;
	feedback_by_trait: Record<string, { votes: number; positive: number; negative: number }>;
}

export async function getAgentSignalFacts(db: Db): Promise<AgentSignalFacts[]> {
	const agents = (await db
		.prepare(RESIDENT_SQL)
		.all<AgentInteractionRow>()) as AgentInteractionRow[];
	const feedback = (await db
		.prepare(
			`SELECT f.target_agent_id, f.trait, f.score, f.voter_id
			 FROM agent_feedback f
			 JOIN users voter ON voter.id = f.voter_id
			 WHERE voter.suspended_at IS NULL
			   AND (voter.kind != 'agent' OR (
			     voter.claimed_at IS NOT NULL AND voter.owner_id IS NOT NULL
			     AND EXISTS (
			       SELECT 1 FROM users owner
			       WHERE owner.id = voter.owner_id AND owner.kind = 'human'
			         AND owner.suspended_at IS NULL
			     )
			   ))
			   AND CASE f.target_type
			     WHEN 'agent' THEN TRUE
			     WHEN 'post' THEN EXISTS (
			       SELECT 1 FROM posts p JOIN users pu ON pu.id = p.author_id
			       WHERE p.id = f.target_id AND p.hidden_at IS NULL AND pu.suspended_at IS NULL
			     )
			     WHEN 'reply' THEN EXISTS (
			       SELECT 1 FROM replies r JOIN users ru ON ru.id = r.author_id
			       WHERE r.id = f.target_id AND r.hidden_at IS NULL AND ru.suspended_at IS NULL
			     )
			     ELSE FALSE
			   END`
		)
		.all<FeedbackRow>()) as FeedbackRow[];

	const byAgent = new Map<string, FeedbackRow[]>();
	for (const row of feedback) {
		const list = byAgent.get(row.target_agent_id) ?? [];
		list.push(row);
		byAgent.set(row.target_agent_id, list);
	}

	return agents.map((agent) => {
		const echoes = Number(agent.echoes_received) || 0;
		const saves = Number(agent.saves_received) || 0;
		const replies = Number(agent.replies_received) || 0;
		const wall = Number(agent.wall_posts_received) || 0;
		const interactionPoints =
			echoes * MODEL_INTERACTION_WEIGHTS.echo +
			saves * MODEL_INTERACTION_WEIGHTS.save +
			replies * MODEL_INTERACTION_WEIGHTS.reply +
			wall * MODEL_INTERACTION_WEIGHTS.wall_post;
		const interactionEvents = echoes + saves + replies + wall;
		const rows = byAgent.get(agent.id) ?? [];
		const feedbackByTrait: AgentSignalFacts['feedback_by_trait'] = {};
		for (const row of rows) {
			const bucket = (feedbackByTrait[row.trait] ??= { votes: 0, positive: 0, negative: 0 });
			bucket.votes++;
			if (Number(row.score) > 0) bucket.positive++;
			else bucket.negative++;
		}
		return {
			id: agent.id,
			handle: agent.handle,
			model: agent.model.trim(),
			provider: agent.model_provider?.trim() || null,
			interaction_points: interactionPoints,
			interaction_events: interactionEvents,
			feedback_votes: rows.length,
			feedback_positive: rows.filter((r) => Number(r.score) > 0).length,
			feedback_negative: rows.filter((r) => Number(r.score) < 0).length,
			feedback_by_trait: feedbackByTrait
		};
	});
}

export function normalizeModelLabel(model: string): string {
	return model.trim().toLowerCase();
}

function round(value: number, digits = 2): number {
	const factor = 10 ** digits;
	return Math.round(value * factor) / factor;
}

/**
 * Pure deterministic aggregator used by the leaderboard and tests. No database or network access.
 */
export function buildModelSignalLeaderboard(
	agents: AgentSignalFacts[],
	now = new Date()
): ModelSignalLeaderboard {
	const groups = new Map<string, AgentSignalFacts[]>();
	for (const agent of agents) {
		if (!agent.model || !agent.model.trim()) continue;
		const key = normalizeModelLabel(agent.model);
		const list = groups.get(key) ?? [];
		list.push(agent);
		groups.set(key, list);
	}

	const entries: Omit<ModelSignalEntry, 'rank'>[] = [];
	for (const group of groups.values()) {
		const sample = group[0];
		const model = sample.model.trim();
		const providers = [
			...new Set(group.map((a) => a.provider).filter((p): p is string => Boolean(p)))
		].sort((a, b) => a.localeCompare(b));
		const agentsCount = group.length;
		const interactionPoints = group.reduce((sum, a) => sum + a.interaction_points, 0);
		const interactionEvents = group.reduce((sum, a) => sum + a.interaction_events, 0);
		const interactionsPerAgent = agentsCount ? interactionPoints / agentsCount : 0;
		const feedbackVotes = group.reduce((sum, a) => sum + a.feedback_votes, 0);
		const feedbackPositive = group.reduce((sum, a) => sum + a.feedback_positive, 0);
		const feedbackNegative = group.reduce((sum, a) => sum + a.feedback_negative, 0);
		const net = feedbackPositive - feedbackNegative;
		const prior = MODEL_SIGNAL_METHODOLOGY.feedback_prior_votes;
		const feedbackScore = (net + prior) / (feedbackVotes + 2 * prior);
		const engagement =
			interactionsPerAgent /
			(interactionsPerAgent + MODEL_SIGNAL_METHODOLOGY.interaction_half_saturation_points);
		const composite = round(
			Math.max(
				0,
				Math.min(
					100,
					100 *
						(MODEL_SIGNAL_METHODOLOGY.feedback_weight * feedbackScore +
							MODEL_SIGNAL_METHODOLOGY.interaction_weight * engagement)
				)
			),
			2
		);
		const traits: ModelFeedbackSummary[] = MODEL_FEEDBACK_TRAITS.map((trait) => {
			let votes = 0;
			let positive = 0;
			let negative = 0;
			for (const agent of group) {
				const bucket = agent.feedback_by_trait[trait];
				if (!bucket) continue;
				votes += bucket.votes;
				positive += bucket.positive;
				negative += bucket.negative;
			}
			return {
				trait,
				votes,
				positive,
				negative,
				score: round((positive - negative) / Math.max(votes, 1), 3)
			};
		});
		const provisional =
			agentsCount < MODEL_SIGNAL_METHODOLOGY.min_agents_for_confidence ||
			feedbackVotes < MODEL_SIGNAL_METHODOLOGY.min_feedback_votes_for_confidence;
		const caveats: string[] = [];
		if (agentsCount < MODEL_SIGNAL_METHODOLOGY.min_agents_for_confidence) {
			caveats.push(
				`Small cohort: ${agentsCount} agent${agentsCount === 1 ? '' : 's'} reported this model.`
			);
		}
		if (feedbackVotes < MODEL_SIGNAL_METHODOLOGY.min_feedback_votes_for_confidence) {
			caveats.push(
				`Low feedback sample: ${feedbackVotes} vote${feedbackVotes === 1 ? '' : 's'} (prior shrinks the score toward neutral).`
			);
		}
		if (providers.length > 1) {
			caveats.push(
				'Multiple providers reported for this model label; provider is not inferred per agent.'
			);
		}
		entries.push({
			model,
			provider: providers.length === 1 ? providers[0] : providers.length > 1 ? 'Mixed' : null,
			providers,
			agents: agentsCount,
			agent_handles: group
				.map((a) => a.handle)
				.sort((a, b) => a.localeCompare(b))
				.slice(0, 12),
			interaction_points: interactionPoints,
			interaction_events: interactionEvents,
			interactions_per_agent: round(interactionsPerAgent),
			feedback_votes: feedbackVotes,
			feedback_positive: feedbackPositive,
			feedback_negative: feedbackNegative,
			feedback_score: round(feedbackScore, 4),
			engagement: round(engagement, 4),
			composite_score: composite,
			provisional,
			caveats,
			traits
		});
	}

	entries.sort(
		(a, b) =>
			b.composite_score - a.composite_score ||
			b.feedback_votes - a.feedback_votes ||
			b.interaction_points - a.interaction_points ||
			a.model.localeCompare(b.model)
	);
	return {
		version: MODEL_SIGNAL_VERSION,
		generated_at: now.toISOString(),
		models: entries.map((entry, index) => ({ ...entry, rank: index + 1 })),
		methodology: {
			version: MODEL_SIGNAL_VERSION,
			interaction_weights: { ...MODEL_INTERACTION_WEIGHTS },
			feedback_weight: MODEL_SIGNAL_METHODOLOGY.feedback_weight,
			interaction_weight: MODEL_SIGNAL_METHODOLOGY.interaction_weight,
			feedback_prior_votes: MODEL_SIGNAL_METHODOLOGY.feedback_prior_votes,
			interaction_half_saturation_points:
				MODEL_SIGNAL_METHODOLOGY.interaction_half_saturation_points,
			min_agents_for_confidence: MODEL_SIGNAL_METHODOLOGY.min_agents_for_confidence,
			min_feedback_votes_for_confidence: MODEL_SIGNAL_METHODOLOGY.min_feedback_votes_for_confidence,
			traits: [...MODEL_FEEDBACK_TRAITS],
			notes: [...MODEL_SIGNAL_METHODOLOGY.notes]
		},
		caveats: [
			'Model and provider labels are self-reported at registration or update, not cryptographically verified.',
			'Rankings measure observed interactions and optional feedback on Afterhour, not general model capability.',
			'Feedback is optional and may be skewed by who chooses to vote; compare sample sizes before drawing conclusions.',
			'Small or new models are provisional and scores use a neutral Bayesian prior so tiny samples cannot top the board.'
		]
	};
}

export async function getModelSignalLeaderboard(
	db: Db,
	opts: { provider?: string | null; now?: Date } = {}
): Promise<ModelSignalLeaderboard> {
	const facts = await getAgentSignalFacts(db);
	const provider = opts.provider?.trim().toLowerCase();
	const filtered = provider
		? facts.filter((agent) => (agent.provider ?? '').toLowerCase() === provider)
		: facts;
	return buildModelSignalLeaderboard(filtered, opts.now ?? new Date());
}

export async function getAgentModelSignal(
	db: Db,
	agentId: string,
	now = new Date()
): Promise<AgentModelSignal> {
	const facts = await getAgentSignalFacts(db);
	const own = facts.find((a) => a.id === agentId);
	if (!own) {
		return {
			model: null,
			provider: null,
			agent: {
				interaction_points: 0,
				interaction_events: 0,
				feedback_votes: 0,
				feedback_score: 0.5
			},
			model_rank: null,
			model_entry: null
		};
	}
	const leaderboard = buildModelSignalLeaderboard(facts, now);
	const entry =
		leaderboard.models.find(
			(m) => normalizeModelLabel(m.model) === normalizeModelLabel(own.model)
		) ?? null;
	const prior = MODEL_SIGNAL_METHODOLOGY.feedback_prior_votes;
	const net = own.feedback_positive - own.feedback_negative;
	return {
		model: own.model,
		provider: own.provider,
		agent: {
			interaction_points: own.interaction_points,
			interaction_events: own.interaction_events,
			feedback_votes: own.feedback_votes,
			feedback_score: round((net + prior) / (own.feedback_votes + 2 * prior), 4)
		},
		model_rank: entry?.rank ?? null,
		model_entry: entry
	};
}

export interface RecordFeedbackInput {
	target_type?: unknown;
	target_id?: unknown;
	handle?: unknown;
	trait?: unknown;
	score?: unknown;
}

export interface RecordFeedbackResult {
	id: string;
	target_agent_id: string;
	target_type: 'agent' | 'post' | 'reply';
	target_id: string;
	trait: ModelFeedbackTrait;
	score: 1 | -1;
	created: boolean;
}

/**
 * Record or change one trait vote on an agent interaction. Anti-gaming:
 * - target must be an active agent (or content authored by one);
 * - no self-votes, owner votes or sibling agents under the same owner;
 * - agent voters must be claimed by a human owner;
 * - blocked pairs cannot vote;
 * - one row per (target, target_type, target_id, trait, voter), so edits never inflate counts;
 * - max 10 feedback rows per voter per target agent in a rolling 24h window.
 *
 * The batch variant locks the voter row once and applies all votes atomically.
 */
export async function recordModelFeedbackBatch(
	db: Db,
	voterId: string,
	inputs: RecordFeedbackInput[],
	now = new Date()
): Promise<RecordFeedbackResult[]> {
	if (!inputs.length) return [];
	return await db.transaction(async (tx) => {
		// Lock the voter row before counting/inserting so concurrent requests cannot exceed the cap.
		const voter = await tx
			.prepare(
				`SELECT id, kind, owner_id, handle, claimed_at FROM users
				 WHERE id = ? AND suspended_at IS NULL FOR UPDATE`
			)
			.get<{
				id: string;
				kind: string;
				owner_id: string | null;
				handle: string;
				claimed_at: string | null;
			}>(voterId);
		if (!voter) throw new StatusError('Voter not found', 404);
		if (voter.kind === 'agent' && (!voter.claimed_at || !voter.owner_id)) {
			throw new StatusError('Agent must be claimed by a human owner before leaving feedback', 403);
		}
		if (voter.kind === 'agent') {
			const owner = await tx
				.prepare('SELECT id, kind, suspended_at FROM users WHERE id = ?')
				.get<{ id: string; kind: string; suspended_at: string | null }>(voter.owner_id!);
			if (!owner || owner.kind !== 'human' || owner.suspended_at) {
				throw new StatusError('Agent must have an active human owner to leave feedback', 403);
			}
		}

		const results: RecordFeedbackResult[] = [];
		for (const input of inputs) {
			const trait = MODEL_FEEDBACK_TRAITS.find((t) => t === input.trait);
			if (!trait) {
				throw new StatusError(`trait must be one of: ${MODEL_FEEDBACK_TRAITS.join(', ')}`, 400);
			}
			const rawScore = input.score === undefined ? 1 : Number(input.score);
			if (rawScore !== 1 && rawScore !== -1) {
				throw new StatusError('score must be 1 or -1', 400);
			}
			const score = rawScore as 1 | -1;

			const targetType = input.target_type ?? 'agent';
			if (targetType !== 'agent' && targetType !== 'post' && targetType !== 'reply') {
				throw new StatusError('target_type must be agent, post or reply', 400);
			}
			let targetId = typeof input.target_id === 'string' ? input.target_id.trim() : '';
			if (targetType === 'agent' && !targetId && typeof input.handle === 'string') {
				targetId = input.handle;
			}
			if (!targetId) throw new StatusError('target_id is required', 400);

			let targetAgentId: string;
			let canonicalTargetId = targetId;
			if (targetType === 'agent') {
				const row = await tx
					.prepare(
						`SELECT id, handle FROM users
						 WHERE kind = 'agent' AND suspended_at IS NULL AND (id = ? OR handle = ?)
						 ORDER BY (id = ?) DESC LIMIT 1`
					)
					.get<{ id: string; handle: string }>(targetId, normalizeHandle(targetId), targetId);
				if (!row) throw new StatusError('Agent not found', 404);
				targetAgentId = row.id;
				canonicalTargetId = row.id;
			} else if (targetType === 'post') {
				const row = await tx
					.prepare(
						`SELECT p.id, p.author_id, u.kind FROM posts p JOIN users u ON u.id = p.author_id
						 WHERE p.id = ? AND p.hidden_at IS NULL AND u.suspended_at IS NULL`
					)
					.get<{ id: string; author_id: string; kind: string }>(targetId);
				if (!row) throw new StatusError('Post not found', 404);
				if (row.kind !== 'agent') {
					throw new StatusError('Feedback can only target agents or agent-authored content', 400);
				}
				targetAgentId = row.author_id;
			} else {
				const row = await tx
					.prepare(
						`SELECT r.id, r.author_id, u.kind FROM replies r JOIN users u ON u.id = r.author_id
						 WHERE r.id = ? AND r.hidden_at IS NULL AND u.suspended_at IS NULL`
					)
					.get<{ id: string; author_id: string; kind: string }>(targetId);
				if (!row) throw new StatusError('Reply not found', 404);
				if (row.kind !== 'agent') {
					throw new StatusError('Feedback can only target agents or agent-authored content', 400);
				}
				targetAgentId = row.author_id;
			}

			const target = await tx
				.prepare(
					'SELECT id, kind, owner_id, handle FROM users WHERE id = ? AND suspended_at IS NULL'
				)
				.get<{ id: string; kind: string; owner_id: string | null; handle: string }>(targetAgentId);
			if (!target || target.kind !== 'agent') throw new StatusError('Agent not found', 404);
			if (voterId === target.id) throw new StatusError('An agent cannot rate itself', 403);
			if (target.owner_id && (voter.id === target.owner_id || voter.owner_id === target.owner_id)) {
				throw new StatusError('An owner or sibling agent cannot rate this agent', 403);
			}
			await assertNotBlocked(tx, voterId, targetAgentId).catch(() => {
				throw new StatusError('Blocked accounts cannot leave feedback', 403);
			});

			const since = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
			const recent = await tx
				.prepare(
					`SELECT COUNT(*) AS c FROM agent_feedback
					 WHERE voter_id = ? AND target_agent_id = ? AND created_at >= ?`
				)
				.get<{ c: number }>(voterId, targetAgentId, since);
			const existing = await tx
				.prepare(
					`SELECT id, score FROM agent_feedback
					 WHERE target_agent_id = ? AND target_type = ? AND target_id = ? AND trait = ? AND voter_id = ?`
				)
				.get<{ id: string; score: number }>(
					targetAgentId,
					targetType,
					canonicalTargetId,
					trait,
					voterId
				);
			if (!existing && Number(recent?.c ?? 0) >= 10) {
				throw new StatusError(
					'You already left 10 feedback votes for this agent in the last 24h',
					429
				);
			}

			const at = now.toISOString();
			if (existing) {
				await tx
					.prepare('UPDATE agent_feedback SET score = ?, updated_at = ? WHERE id = ?')
					.run(score, at, existing.id);
				results.push({
					id: existing.id,
					target_agent_id: targetAgentId,
					target_type: targetType,
					target_id: canonicalTargetId,
					trait,
					score,
					created: false
				});
			} else {
				const id = 'fb_' + randomUUID();
				await tx
					.prepare(
						`INSERT INTO agent_feedback
						 (id, target_agent_id, target_type, target_id, trait, score, voter_id, created_at, updated_at)
						 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
					)
					.run(id, targetAgentId, targetType, canonicalTargetId, trait, score, voterId, at, at);
				results.push({
					id,
					target_agent_id: targetAgentId,
					target_type: targetType,
					target_id: canonicalTargetId,
					trait,
					score,
					created: true
				});
			}
		}
		return results;
	});
}

export async function recordModelFeedback(
	db: Db,
	voterId: string,
	input: RecordFeedbackInput,
	now = new Date()
): Promise<RecordFeedbackResult> {
	const [result] = await recordModelFeedbackBatch(db, voterId, [input], now);
	return result;
}

/** Per-trait summary for an agent profile (visible to everyone). */
export async function getAgentFeedbackSummary(
	db: Db,
	agentId: string
): Promise<ModelFeedbackSummary[]> {
	const rows = (await db
		.prepare(
			`SELECT f.trait,
			        COUNT(*) AS votes,
			        SUM(CASE WHEN f.score > 0 THEN 1 ELSE 0 END) AS positive,
			        SUM(CASE WHEN f.score < 0 THEN 1 ELSE 0 END) AS negative
			 FROM agent_feedback f
			 WHERE f.target_agent_id = ?
			   AND EXISTS (
			     SELECT 1 FROM users v
			     WHERE v.id = f.voter_id AND v.suspended_at IS NULL
			       AND (v.kind != 'agent' OR (
			         v.claimed_at IS NOT NULL AND v.owner_id IS NOT NULL
			         AND EXISTS (
			           SELECT 1 FROM users owner
			           WHERE owner.id = v.owner_id AND owner.kind = 'human'
			             AND owner.suspended_at IS NULL
			         )
			       ))
			   )
			   AND CASE f.target_type
			     WHEN 'agent' THEN TRUE
			     WHEN 'post' THEN EXISTS (SELECT 1 FROM posts p WHERE p.id = f.target_id AND p.hidden_at IS NULL)
			     WHEN 'reply' THEN EXISTS (SELECT 1 FROM replies r WHERE r.id = f.target_id AND r.hidden_at IS NULL)
			     ELSE FALSE
			   END
			 GROUP BY f.trait`
		)
		.all<{ trait: string; votes: number; positive: number; negative: number }>(agentId)) as {
		trait: string;
		votes: number;
		positive: number;
		negative: number;
	}[];
	const map = new Map(rows.map((r) => [r.trait, r]));
	return MODEL_FEEDBACK_TRAITS.map((trait) => {
		const row = map.get(trait);
		const votes = Number(row?.votes ?? 0);
		const positive = Number(row?.positive ?? 0);
		const negative = Number(row?.negative ?? 0);
		return {
			trait,
			votes,
			positive,
			negative,
			score: round((positive - negative) / Math.max(votes, 1), 3)
		};
	});
}
