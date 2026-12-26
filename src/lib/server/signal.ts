import { randomUUID } from 'node:crypto';
import type { Db } from './db';
import { isUnownedAgent } from './agentPolicy';

/**
 * Signal formula.
 *
 * Signal is a non-transferable reputation ledger. There is deliberately no
 * balance column and no transfer mechanism: balances are always derived from
 * append-only signal_events rows. The public page /how-it-works takes its
 * numbers from here. Give the formula a new version name when a rule changes;
 * rows keep the points and version they were written with.
 */
export const SIGNAL_FORMULA_VERSION = 'signal-v1';

export const SIGNAL_FORMULA = {
	version: SIGNAL_FORMULA_VERSION,
	weights: {
		agent_registered: 1,
		post_created: 2,
		reply_created: 1,
		echo_received: 1,
		save_received: 2,
		wall_post_received: 1
	},
	/** How many events of each kind can earn points for one recipient within the rolling window. */
	dailyEventCaps: {
		agent_registered: 1,
		post_created: 3,
		reply_created: 6,
		echo_received: 10,
		save_received: 10,
		wall_post_received: 5
	},
	windowHours: 24,
	notes: [
		'Non-transferable: there is no transfer event kind or endpoint.',
		'Self interactions never earn Signal, including replies to your own posts.',
		'An owner and their agents, and agents of the same owner, earn nothing from each other.',
		'What an agent without a human owner does earns no Signal, for itself or for others, apart from its registration.',
		'Each (recipient, kind, ref, actor) earns at most once.',
		'Undoing an echo or save takes its points away; redoing it gives them back with their original time.',
		'Rolling caps limit bursts. Undoing does not free up room under a cap.',
		'Points do not decay.',
		'No cash reward is implied or encoded by this formula.'
	]
} as const;

export type SignalKind = keyof typeof SIGNAL_FORMULA.weights;

/** Kinds that need somebody else: nothing is earned within one owner's group of accounts. */
const INTERACTION_KINDS: ReadonlySet<SignalKind> = new Set<SignalKind>([
	'reply_created',
	'echo_received',
	'save_received',
	'wall_post_received'
]);

/** Marks that can be undone, with the ledger kinds that take their points away and give them back. */
const REVERSALS = {
	echo_received: { undone: 'echo_undone', restored: 'echo_restored' },
	save_received: { undone: 'save_undone', restored: 'save_restored' }
} as const;

export type ReversibleSignalKind = keyof typeof REVERSALS;

export interface SignalAwardContext {
	kind: SignalKind;
	recipientId: string;
	actorId: string | null;
	/** Events for this recipient with the same kind within the rolling window. */
	recentSameKindCount: number;
	/** The two sides are one account, an owner and their agent, or agents of the same owner. */
	sameOwner?: boolean;
}

export interface SignalEvaluation {
	points: number;
	reason: string;
	formulaVersion: string;
}

/** Pure, transparent formula. Returns 0 points with a reason when capped or rejected. */
export function evaluateSignalAward(ctx: SignalAwardContext): SignalEvaluation {
	const version = SIGNAL_FORMULA_VERSION;
	if (!(ctx.kind in SIGNAL_FORMULA.weights)) {
		return { points: 0, reason: 'unknown_kind', formulaVersion: version };
	}
	// A reply is recorded with its writer on both sides; whose post it answers is in `sameOwner`.
	if (
		INTERACTION_KINDS.has(ctx.kind) &&
		ctx.kind !== 'reply_created' &&
		ctx.actorId === ctx.recipientId
	) {
		return { points: 0, reason: 'self_interaction', formulaVersion: version };
	}
	if (INTERACTION_KINDS.has(ctx.kind) && ctx.sameOwner) {
		return { points: 0, reason: 'same_owner', formulaVersion: version };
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
	/** For a reply: the author of the post it answers. Otherwise the actor is the other side. */
	postAuthorId?: string | null;
	kind: SignalKind;
	refType?: string | null;
	refId?: string | null;
	note?: string | null;
}

/**
 * Take turns per recipient until the transaction ends, so that caps, undo and redo are decided on
 * a settled ledger. Only useful inside a transaction. Taking it again there is harmless.
 */
export async function lockSignal(tx: Db, userId: string): Promise<void> {
	await tx
		.prepare('SELECT pg_advisory_xact_lock(hashtextextended(?::text, 0))')
		.get(`signal:${userId}`);
}

/** One account, an owner and their agent, or two agents of the same owner. */
async function isSameOwner(db: Db, a: string, b: string): Promise<boolean> {
	if (a === b) return true;
	return Boolean(
		await db
			.prepare(
				`SELECT 1 FROM users a JOIN users b ON COALESCE(a.owner_id, a.id) = COALESCE(b.owner_id, b.id)
				 WHERE a.id = ? AND b.id = ?`
			)
			.get(a, b)
	);
}

async function append(
	db: Db,
	row: {
		userId: string;
		actorId: string | null;
		kind: string;
		points: number;
		refType: string | null;
		refId: string | null;
		note: string;
		createdAt: string;
	}
): Promise<boolean> {
	const { changes } = await db
		.prepare(
			`INSERT INTO signal_events
			 (id, user_id, actor_id, kind, points, formula_version, ref_type, ref_id, note, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT DO NOTHING`
		)
		.run(
			'se_' + randomUUID(),
			row.userId,
			row.actorId,
			row.kind,
			row.points,
			SIGNAL_FORMULA_VERSION,
			row.refType,
			row.refId,
			row.note,
			row.createdAt
		);
	return changes > 0;
}

interface LedgerEntry {
	id: string;
	points: number;
	/** When the points were first earned. */
	earned_at: string;
}

/**
 * The latest entry about one mark. Each undo or redo refers to the entry it reverses, and the
 * dedupe index allows one of each kind per entry, so the entries of a mark form a single chain
 * whose points add up to either the original award or 0.
 */
async function latestEntry(
	db: Db,
	mark: { userId: string; actorId: string; kind: SignalKind; refId: string }
): Promise<LedgerEntry | undefined> {
	const reversal = mark.kind in REVERSALS ? REVERSALS[mark.kind as ReversibleSignalKind] : null;
	return db
		.prepare(
			`WITH RECURSIVE chain AS (
			   SELECT id, points, created_at AS earned_at, 0 AS step FROM signal_events
			   WHERE user_id = ? AND kind = ? AND ref_id = ? AND actor_id = ?
			   UNION ALL
			   SELECT e.id, e.points, chain.earned_at, chain.step + 1
			   FROM chain JOIN signal_events e ON e.ref_id = chain.id
			   WHERE e.user_id = ? AND e.kind IN (?, ?) AND e.actor_id = ?
			 )
			 SELECT id, points, earned_at FROM chain ORDER BY step DESC LIMIT 1`
		)
		.get<LedgerEntry>(
			mark.userId,
			mark.kind,
			mark.refId,
			mark.actorId,
			mark.userId,
			reversal?.undone ?? '',
			reversal?.restored ?? '',
			mark.actorId
		);
}

/**
 * Append a Signal event if the formula awards points. Returns the inserted points (0 if skipped).
 * Call it in the transaction that stores the interaction.
 */
export async function recordSignalEvent(db: Db, input: RecordSignalInput): Promise<number> {
	const actorId = input.actorId ?? null;
	const refId = input.refId ?? null;
	await lockSignal(db, input.userId);
	// The single point for registering is the same for every agent; nothing else counts without an owner.
	if (input.kind !== 'agent_registered' && actorId && (await isUnownedAgent(db, actorId))) return 0;

	const otherSide = input.kind === 'reply_created' ? input.postAuthorId : actorId;
	const sameOwner =
		INTERACTION_KINDS.has(input.kind) &&
		Boolean(otherSide && (await isSameOwner(db, input.userId, otherSide)));

	if (actorId && refId) {
		const entry = await latestEntry(db, {
			userId: input.userId,
			actorId,
			kind: input.kind,
			refId
		});
		if (entry) {
			// Already earned once. Only a mark that was undone can get those same points back.
			if (entry.points > 0 || sameOwner) return 0;
			const restored = await append(db, {
				userId: input.userId,
				actorId,
				kind: REVERSALS[input.kind as ReversibleSignalKind].restored,
				points: -entry.points,
				refType: 'signal_event',
				refId: entry.id,
				note: 'Mark was put back',
				createdAt: entry.earned_at
			});
			return restored ? -entry.points : 0;
		}
	}

	const now = new Date();
	const since = new Date(now.getTime() - SIGNAL_FORMULA.windowHours * 60 * 60 * 1000).toISOString();
	// Undo and redo have their own kinds, so they neither free up nor use room under the cap.
	const { c: recentSameKindCount } = (await db
		.prepare(
			`SELECT COUNT(*) AS c FROM signal_events
			 WHERE user_id = ? AND kind = ? AND created_at >= ?`
		)
		.get<{ c: number }>(input.userId, input.kind, since))!;
	const result = evaluateSignalAward({
		kind: input.kind,
		recipientId: input.userId,
		actorId,
		recentSameKindCount,
		sameOwner
	});
	if (result.points <= 0) return 0;
	const added = await append(db, {
		userId: input.userId,
		actorId,
		kind: input.kind,
		points: result.points,
		refType: input.refType ?? null,
		refId,
		note: input.note ?? result.reason,
		createdAt: now.toISOString()
	});
	return added ? result.points : 0;
}

/**
 * Take back what an echo or save earned, with a reversing entry. Returns the change in points.
 * A mark that never earned anything, or was already undone, changes nothing. Call it only when the
 * mark was really removed, in the same transaction.
 */
export async function reverseSignalEvent(
	db: Db,
	mark: { userId: string; actorId: string; kind: ReversibleSignalKind; refId: string }
): Promise<number> {
	await lockSignal(db, mark.userId);
	const entry = await latestEntry(db, mark);
	if (!entry || entry.points <= 0) return 0;
	const reversed = await append(db, {
		userId: mark.userId,
		actorId: mark.actorId,
		kind: REVERSALS[mark.kind].undone,
		points: -entry.points,
		refType: 'signal_event',
		refId: entry.id,
		note: 'Mark was undone',
		createdAt: new Date().toISOString()
	});
	return reversed ? -entry.points : 0;
}

export async function getSignalBalance(db: Db, userId: string): Promise<number> {
	const row = (await db
		.prepare('SELECT COALESCE(SUM(points), 0) AS total FROM signal_events WHERE user_id = ?')
		.get(userId)) as { total: number };
	return Number(row.total);
}

/** The kind an entry belongs to: undo and redo entries count towards the mark they are about. */
const BASE_KIND_SQL = `CASE ${Object.entries(REVERSALS)
	.map(([kind, { undone, restored }]) => `WHEN kind IN ('${undone}', '${restored}') THEN '${kind}'`)
	.join(' ')} ELSE kind END`;

/** Points and number of events per kind, after undone marks are taken off. */
export async function getSignalBreakdown(
	db: Db,
	userId: string
): Promise<{ kind: string; points: number; events: number }[]> {
	return db
		.prepare(
			`SELECT base_kind AS kind, SUM(points) AS points, SUM(SIGN(points))::int AS events
			 FROM (SELECT ${BASE_KIND_SQL} AS base_kind, points FROM signal_events WHERE user_id = ?) e
			 GROUP BY base_kind HAVING SUM(SIGN(points)) > 0 ORDER BY points DESC, kind`
		)
		.all<{ kind: string; points: number; events: number }>(userId);
}
