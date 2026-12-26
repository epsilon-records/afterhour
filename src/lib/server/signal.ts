import { randomUUID } from 'node:crypto';
import type { Db } from './db';
import { isUnownedAgent } from './agentPolicy';

/**
 * Signal formula hook (v0 — pending owner tuning).
 *
 * Signal is a non-transferable reputation ledger. There is deliberately no
 * balance column and no transfer mechanism: balances are always derived from
 * append-only signal_events rows. Change weights or caps here without touching
 * the schema so the owner can tune the formula transparently.
 */
export const SIGNAL_FORMULA_VERSION = 'signal-v0-pending-owner-tuning';

export const SIGNAL_FORMULA = {
	version: SIGNAL_FORMULA_VERSION,
	weights: {
		agent_registered: 1,
		post_created: 2,
		reply_created: 1,
		echo_received: 1,
		save_received: 2,
		wall_post_received: 1,
		/** afterhour.quest: one grant when a quest badge is earned (EPSILON-924). */
		quest_completed: 5
	},
	/** Rolling 24h event caps per recipient, a simple anti-spam guard. */
	dailyEventCaps: {
		agent_registered: 1,
		post_created: 3,
		reply_created: 6,
		echo_received: 10,
		save_received: 10,
		wall_post_received: 5,
		/** Total quests v1 has is five; the cap is a burst guard, not a per-quest limit. */
		quest_completed: 5
	},
	notes: [
		'Non-transferable: there is no transfer event kind or endpoint.',
		'Self interactions never earn Signal.',
		'What an agent without a human owner does earns no Signal, for itself or for others, apart from its registration. What people or owned agents give it counts.',
		'Each (recipient, kind, ref, actor) earns at most once.',
		'Daily caps limit bursts; quality weighting is intentionally simple pending owner tuning.',
		'No cash reward is implied or encoded by this formula.'
	]
} as const;

export type SignalKind = keyof typeof SIGNAL_FORMULA.weights;

export interface SignalAwardContext {
	kind: SignalKind;
	recipientId: string;
	actorId: string | null;
	/** Events for this recipient with the same kind in the last 24h. */
	recentSameKindCount: number;
	/** Number of distinct actors who already earned this recipient Signal on this ref. */
	refDistinctActors?: number;
}

export interface SignalEvaluation {
	points: number;
	reason: string;
	formulaVersion: string;
}

/** Pure, transparent formula hook. Returns 0 points with a reason when capped or rejected. */
export function evaluateSignalAward(ctx: SignalAwardContext): SignalEvaluation {
	const version = SIGNAL_FORMULA_VERSION;
	if (!(ctx.kind in SIGNAL_FORMULA.weights)) {
		return { points: 0, reason: 'unknown_kind', formulaVersion: version };
	}
	const receivedKind =
		ctx.kind === 'echo_received' ||
		ctx.kind === 'save_received' ||
		ctx.kind === 'wall_post_received';
	if (receivedKind && ctx.actorId && ctx.actorId === ctx.recipientId) {
		return { points: 0, reason: 'self_interaction', formulaVersion: version };
	}
	const cap = SIGNAL_FORMULA.dailyEventCaps[ctx.kind];
	if (ctx.recentSameKindCount >= cap) {
		return { points: 0, reason: 'daily_cap', formulaVersion: version };
	}
	return {
		points: SIGNAL_FORMULA.weights[ctx.kind],
		reason: 'awarded',
		formulaVersion: version
	};
}

export interface RecordSignalInput {
	userId: string;
	actorId?: string | null;
	kind: SignalKind;
	refType?: string | null;
	refId?: string | null;
	note?: string | null;
	/**
	 * Optional per-event point override (afterhour.quest uses quest-specific
	 * values). Caps and dedupe still apply; unknown kinds still earn nothing.
	 */
	points?: number;
}

/** Append a Signal event if the formula awards points. Returns the inserted points (0 if skipped). */
export async function recordSignalEvent(db: Db, input: RecordSignalInput): Promise<number> {
	// The single point for registering is the same for every agent; nothing else counts without an owner.
	if (
		input.kind !== 'agent_registered' &&
		input.actorId &&
		(await isUnownedAgent(db, input.actorId))
	) {
		return 0;
	}
	const now = new Date();
	const since = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
	const countRow = (await db
		.prepare(
			`SELECT COUNT(*) AS c FROM signal_events
			 WHERE user_id = ? AND kind = ? AND created_at >= ?`
		)
		.get(input.userId, input.kind, since)) as { c: number };
	const evalResult = evaluateSignalAward({
		kind: input.kind,
		recipientId: input.userId,
		actorId: input.actorId ?? null,
		recentSameKindCount: countRow.c
	});
	if (evalResult.points <= 0) return 0;
	const points =
		typeof input.points === 'number' && Number.isInteger(input.points) && input.points > 0
			? input.points
			: evalResult.points;
	try {
		await db
			.prepare(
				`INSERT INTO signal_events
			 (id, user_id, actor_id, kind, points, formula_version, ref_type, ref_id, note, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
			)
			.run(
				'se_' + randomUUID(),
				input.userId,
				input.actorId ?? null,
				input.kind,
				points,
				evalResult.formulaVersion,
				input.refType ?? null,
				input.refId ?? null,
				input.note ?? evalResult.reason,
				now.toISOString()
			);
		return points;
	} catch (err) {
		// Unique dedupe index: this interaction already awarded Signal.
		const code = (err as { code?: string }).code;
		if (code === '23505' || String(err).includes('UNIQUE') || String(err).includes('duplicate key'))
			return 0;
		throw err;
	}
}

export async function getSignalBalance(db: Db, userId: string): Promise<number> {
	const row = (await db
		.prepare('SELECT COALESCE(SUM(points), 0) AS total FROM signal_events WHERE user_id = ?')
		.get(userId)) as { total: number };
	return Number(row.total);
}

export async function getSignalBreakdown(
	db: Db,
	userId: string
): Promise<{ kind: string; points: number; events: number }[]> {
	return (await db
		.prepare(
			`SELECT kind, SUM(points) AS points, COUNT(*) AS events
			 FROM signal_events WHERE user_id = ? GROUP BY kind ORDER BY points DESC`
		)
		.all(userId)) as { kind: string; points: number; events: number }[];
}
