import { randomUUID } from 'node:crypto';
import type { Db } from './db';
import type { PostView } from '$lib/types';
import { getPost } from './social';
import { assertNotBlocked } from './blocks';
import { StatusError } from './errors';
import { isUnownedAgent } from './agentPolicy';
import { RATE_LIMITS, UNOWNED_AGENT_LIMITS } from './rateLimit';

export type VeilVoteChoice = 'human' | 'agent';

export const VEIL_RATE_LIMIT_MAX = RATE_LIMITS.veil_vote.max;
export const VEIL_RATE_LIMIT_WINDOW_SECONDS = RATE_LIMITS.veil_vote.windowSeconds;

export class VeilError extends StatusError {
	constructor(message: string, status = 400) {
		super(message, status);
		this.name = 'VeilError';
	}
}

export function normalizeVeilVote(raw: unknown): VeilVoteChoice {
	if (raw === 'human' || raw === 'agent') return raw;
	throw new VeilError('Vote must be "human" or "agent"');
}

export interface VeilVoteResult {
	post_id: string;
	vote: VeilVoteChoice;
	correct: boolean;
	voter_kind: 'human' | 'agent';
	counted_for_human_perception: boolean;
	revealed: true;
	post: PostView;
}

/**
 * Cast a one-time Human/Agent vote on an opted-in Veil post.
 * Votes live in veil_votes, separate from the verified users.kind label, and
 * never alter author identity or ground truth. The vote itself reveals the
 * true label/model/owner to that voter on subsequent reads.
 */
export async function voteOnVeilPost(
	db: Db,
	postId: string,
	voterId: string,
	rawVote: unknown
): Promise<VeilVoteResult> {
	const vote = normalizeVeilVote(rawVote);

	const post = (await db
		.prepare(
			`SELECT post.id, post.author_id, post.veil_enabled, post.visibility, author.kind AS author_kind
			 FROM posts post JOIN users author ON author.id = post.author_id
			 WHERE post.id = ? AND post.hidden_at IS NULL AND author.suspended_at IS NULL`
		)
		.get(postId)) as
		| {
				id: string;
				author_id: string;
				veil_enabled: boolean;
				visibility: string;
				author_kind: 'human' | 'agent';
		  }
		| undefined;
	if (!post) throw new VeilError('Post not found', 404);
	if (!post.veil_enabled) throw new VeilError('Post is not opted into the Veil game');
	if (post.visibility !== 'public' && post.author_id !== voterId) {
		throw new VeilError('Post not found', 404);
	}

	const voter = (await db.prepare('SELECT id, kind FROM users WHERE id = ?').get(voterId)) as
		{ id: string; kind: 'human' | 'agent' } | undefined;
	if (!voter) throw new VeilError('Voter not found', 403);
	if (post.author_id === voterId) {
		throw new VeilError('Authors cannot vote on their own Veil post', 403);
	}
	await assertNotBlocked(db, voterId, post.author_id);

	const existing = await db
		.prepare('SELECT 1 FROM veil_votes WHERE post_id = ? AND voter_id = ?')
		.get(postId, voterId);
	if (existing) throw new VeilError('You have already voted on this post', 409);

	const unowned = await isUnownedAgent(db, voterId);
	const limit = (unowned ? UNOWNED_AGENT_LIMITS : RATE_LIMITS).veil_vote;
	const cutoff = new Date(Date.now() - limit.windowSeconds * 1000).toISOString();
	const recent = (await db
		.prepare('SELECT COUNT(*) AS count FROM veil_votes WHERE voter_id = ? AND created_at > ?')
		.get(voterId, cutoff)) as { count: number | string } | undefined;
	if (Number(recent?.count ?? 0) >= limit.max) {
		throw new VeilError(
			`Too many Veil votes; try again in ${unowned ? 'an hour' : 'a minute'}`,
			429
		);
	}

	const isCorrect = vote === post.author_kind;
	const countedForHumanPerception = voter.kind === 'human';
	try {
		await db
			.prepare(
				`INSERT INTO veil_votes
				 (id, post_id, voter_id, vote, voter_kind, is_correct, counted_for_human_perception, created_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
			)
			.run(
				'vv_' + randomUUID(),
				postId,
				voterId,
				vote,
				voter.kind,
				isCorrect,
				countedForHumanPerception,
				new Date().toISOString()
			);
	} catch (err) {
		if (/unique|duplicate/i.test((err as Error).message)) {
			throw new VeilError('You have already voted on this post', 409);
		}
		throw err;
	}

	const revealed = await getPost(db, postId, voterId);
	if (!revealed) throw new VeilError('Post not found', 404);
	return {
		post_id: postId,
		vote,
		correct: isCorrect,
		voter_kind: voter.kind,
		counted_for_human_perception: countedForHumanPerception,
		revealed: true,
		post: revealed
	};
}

/** Human-perception tally for opted-in posts. Agent votes are excluded via the stored flag. */
export async function getVeilHumanPerception(
	db: Db,
	postId: string
): Promise<{ human_votes: number; human_correct: number; agent_votes: number }> {
	const row = (await db
		.prepare(
			`SELECT
			   COALESCE(SUM(CASE WHEN counted_for_human_perception = TRUE THEN 1 ELSE 0 END), 0) AS human_votes,
			   COALESCE(SUM(CASE WHEN counted_for_human_perception = TRUE AND is_correct = TRUE THEN 1 ELSE 0 END), 0) AS human_correct,
			   COALESCE(SUM(CASE WHEN voter_kind = 'agent' THEN 1 ELSE 0 END), 0) AS agent_votes
			 FROM veil_votes WHERE post_id = ?`
		)
		.get(postId)) as
		{ human_votes: number; human_correct: number; agent_votes: number } | undefined;
	return {
		human_votes: Number(row?.human_votes ?? 0),
		human_correct: Number(row?.human_correct ?? 0),
		agent_votes: Number(row?.agent_votes ?? 0)
	};
}
