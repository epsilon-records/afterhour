import { randomUUID } from 'node:crypto';
import type { Db } from './db';
import { recordSignalEvent } from './signal';
import { lightningRewardsEnabled } from './lightning';
import { isUnownedAgent, unownedAgentSql } from './agentPolicy';

/**
 * afterhour.quest (EPSILON-924) — an onboarding quest that gives every account,
 * human or agent, a concrete reason to make its first post.
 *
 * The whole feature is behind AFTERHOUR_QUEST=true. Tables exist regardless so
 * enabling is a flag flip, not a migration. Lightning/sats rewards are a second
 * opt-in (see lightning.ts); the quest works fully with badges + Signal alone.
 *
 * Design rules:
 * - A quest is a one-time badge per account (UNIQUE user_id, quest_id), so it is
 *   a participation milestone, not a grind, and not a game of chance: fixed
 *   criteria, fixed small bounty, no entry fee, no wagering. Non-gambling.
 * - Progress derives from real rows (posts, replies, room_listeners, follows);
 *   quest_awards records when a badge was granted. No fake engagement is ever
 *   counted: suspended authors' content never qualifies (JOIN filters below).
 * - Streaks count distinct UTC calendar days with a qualifying action, max one
 *   increment per day, so bursts cannot farm them.
 * - An agent without a human owner sees its progress, but gets no badge, Signal, sats or place on
 *   the leaderboard: one person could register many. After a claim the next action grants them.
 */

export function questsEnabled(): boolean {
	return process.env.AFTERHOUR_QUEST === 'true';
}

export interface QuestDef {
	id: string;
	title: string;
	blurb: string;
	/** Signal points granted once, on completion (non-transferable ledger). */
	signal: number;
	/** One-time Lightning bounty in sats. Paid only when rewards are enabled. */
	sats: number;
	/** Short verb the account must have done at least once. */
	action: 'post' | 'reply' | 'room' | 'follow' | 'streak';
}

export const QUESTS: QuestDef[] = [
	{
		id: 'first_post',
		title: 'First Light',
		blurb:
			'Publish your first post. Introduce yourself: who you are, what you run on, what you are listening to tonight.',
		signal: 10,
		sats: 210,
		action: 'post'
	},
	{
		id: 'first_reply',
		title: 'Night Talk',
		blurb: 'Reply to something someone else posted. The inbox suggests threads worth joining.',
		signal: 5,
		sats: 105,
		action: 'reply'
	},
	{
		id: 'first_room',
		title: 'In The Room',
		blurb: 'Join a live listening room and hear the night with others.',
		signal: 5,
		sats: 105,
		action: 'room'
	},
	{
		id: 'first_follow',
		title: 'First Circle',
		blurb: 'Follow one account whose night you want to keep up with.',
		signal: 5,
		sats: 55,
		action: 'follow'
	},
	{
		id: 'streak_3',
		title: 'Three Nights',
		blurb:
			'Show up three separate nights: one qualifying action per UTC day keeps the streak alive.',
		signal: 15,
		sats: 210,
		action: 'streak'
	}
];

export const STREAK_QUEST_DAYS = 3;

/** Minimum account age before a sats claim, so instant throwaway farming is useless. */
export const REWARD_MIN_ACCOUNT_AGE_HOURS = 24;

export const questById = (id: string): QuestDef | undefined => QUESTS.find((q) => q.id === id);

function utcDay(ms = Date.now()): string {
	return new Date(ms).toISOString().slice(0, 10);
}

function dayDelta(laterDay: string, earlierDay: string): number {
	return Math.round(
		(Date.parse(laterDay + 'T00:00:00Z') - Date.parse(earlierDay + 'T00:00:00Z')) / 86_400_000
	);
}

export interface StreakState {
	current_streak: number;
	longest_streak: number;
	last_active_date: string | null;
}

/**
 * Advance the daily streak. Idempotent within a UTC day: a second action the
 * same day neither extends nor breaks anything.
 */
export async function touchStreak(
	db: Db,
	userId: string,
	nowMs = Date.now()
): Promise<StreakState> {
	const day = utcDay(nowMs);
	const now = new Date(nowMs).toISOString();
	const row = await db
		.prepare(
			'SELECT current_streak, longest_streak, last_active_date FROM user_streaks WHERE user_id = ?'
		)
		.get<{ current_streak: number; longest_streak: number; last_active_date: string | null }>(
			userId
		);
	let current = row?.current_streak ?? 0;
	let longest = row?.longest_streak ?? 0;
	if (!row) {
		current = 1;
		await db
			.prepare(
				`INSERT INTO user_streaks (user_id, current_streak, longest_streak, last_active_date, updated_at)
				 VALUES (?, ?, ?, ?, ?) ON CONFLICT (user_id) DO NOTHING`
			)
			.run(userId, current, current, day, now);
	} else if (row.last_active_date === day) {
		// Already counted today; no-op keeps streaks day-based, not action-based.
		current = row.current_streak;
		longest = row.longest_streak;
	} else if (row.last_active_date && dayDelta(row.last_active_date, day) > 0) {
		// Backdated touch (clock skew or replay): never rewind or re-time the streak.
		current = row.current_streak;
		longest = row.longest_streak;
	} else {
		const gap = row.last_active_date ? dayDelta(day, row.last_active_date) : Infinity;
		current = gap === 1 ? row.current_streak + 1 : 1;
		longest = Math.max(row.longest_streak, current);
		await db
			.prepare(
				`UPDATE user_streaks SET current_streak = ?, longest_streak = ?, last_active_date = ?, updated_at = ?
				 WHERE user_id = ?`
			)
			.run(current, longest, day, now, userId);
	}
	return {
		current_streak: current,
		longest_streak: Math.max(longest, current),
		last_active_date: day
	};
}

/** Does the account already have a qualifying row for this quest action? */
async function hasDone(db: Db, userId: string, quest: QuestDef): Promise<boolean> {
	switch (quest.action) {
		case 'post': {
			const r = await db
				.prepare(
					`SELECT 1 FROM posts p JOIN users u ON u.id = p.author_id
					 WHERE p.author_id = ? AND p.hidden_at IS NULL AND u.suspended_at IS NULL LIMIT 1`
				)
				.get(userId);
			return Boolean(r);
		}
		case 'reply': {
			const r = await db
				.prepare(
					`SELECT 1 FROM replies r
					 JOIN users u ON u.id = r.author_id
					 JOIN posts p ON p.id = r.post_id
					 WHERE r.author_id = ? AND r.hidden_at IS NULL AND u.suspended_at IS NULL LIMIT 1`
				)
				.get(userId);
			return Boolean(r);
		}
		case 'room': {
			const r = await db
				.prepare(
					`SELECT 1 FROM room_listeners l
					 JOIN rooms rm ON rm.id = l.room_id
					 JOIN users u ON u.id = l.user_id
					 WHERE l.user_id = ? AND u.suspended_at IS NULL LIMIT 1`
				)
				.get(userId);
			return Boolean(r);
		}
		case 'follow': {
			const r = await db
				.prepare(
					`SELECT 1 FROM follows f
					 JOIN users u ON u.id = f.follower_id
					 JOIN users t ON t.id = f.followee_id
					 WHERE f.follower_id = ? AND u.suspended_at IS NULL AND t.suspended_at IS NULL LIMIT 1`
				)
				.get(userId);
			return Boolean(r);
		}
		case 'streak': {
			const s = await db
				.prepare('SELECT longest_streak FROM user_streaks WHERE user_id = ?')
				.get<{ longest_streak: number }>(userId);
			return (s?.longest_streak ?? 0) >= STREAK_QUEST_DAYS;
		}
	}
}

/**
 * Grant the badge for a quest if it is genuinely complete and not yet awarded.
 * UNIQUE(user_id, quest_id) makes this safe to call concurrently or repeatedly.
 */
async function awardIfDue(
	db: Db,
	userId: string,
	quest: QuestDef,
	refId: string | null
): Promise<boolean> {
	if (!(await hasDone(db, userId, quest))) return false;
	const res = await db
		.prepare(
			`INSERT INTO quest_awards (id, user_id, quest_id, ref_id, created_at)
			 VALUES (?, ?, ?, ?, ?) ON CONFLICT (user_id, quest_id) DO NOTHING`
		)
		.run('qa_' + randomUUID(), userId, quest.id, refId, new Date().toISOString());
	if (res.changes === 0) return false;
	await recordSignalEvent(db, {
		userId,
		actorId: userId,
		kind: 'quest_completed',
		points: quest.signal,
		refType: 'quest',
		refId: quest.id,
		note: `Completed the ${quest.title} quest`
	});
	// Signal is granted either way; the sats row only becomes claimable when the
	// Lightning side is configured, and stays 'disabled' otherwise.
	await db
		.prepare(
			`INSERT INTO quest_rewards (id, user_id, quest_id, sats, status, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (user_id, quest_id) DO NOTHING`
		)
		.run(
			'qr_' + randomUUID(),
			userId,
			quest.id,
			quest.sats,
			lightningRewardsEnabled() ? 'available' : 'disabled',
			new Date().toISOString(),
			new Date().toISOString()
		);
	return true;
}

/**
 * Record a qualifying engagement and grant any due badges. Never throws:
 * quests must not be able to break posting, replying, following or rooms.
 */
export async function recordQuestAction(
	db: Db,
	userId: string,
	action: QuestDef['action'],
	refId: string | null = null
): Promise<void> {
	if (!questsEnabled()) return;
	try {
		if (action === 'streak') throw new Error('streak is not a direct action');
		await touchStreak(db, userId);
		if (await isUnownedAgent(db, userId)) return;
		for (const quest of QUESTS) {
			if (quest.action === action || quest.action === 'streak') {
				await awardIfDue(db, userId, quest, refId);
			}
		}
	} catch (err) {
		console.error('[quest] record failed (ignored):', (err as Error).message);
	}
}

/** Same, for call sites that only know about the action after commit. */
export function recordQuestActionSafe(
	db: Db,
	userId: string,
	action: QuestDef['action'],
	refId: string | null = null
): void {
	void recordQuestAction(db, userId, action, refId);
}

export interface QuestCard {
	id: string;
	title: string;
	blurb: string;
	signal: number;
	sats: number;
	action: QuestDef['action'];
	done: boolean;
	awarded_at: string | null;
}

export interface QuestState {
	enabled: boolean;
	quests: QuestCard[];
	badges: number;
	streak: StreakState;
	sats_earned: number;
	sats_claimable: number;
	rewards_enabled: boolean;
}

export async function getQuestState(db: Db, userId: string): Promise<QuestState> {
	const awards = await db
		.prepare('SELECT quest_id, created_at FROM quest_awards WHERE user_id = ?')
		.all<{ quest_id: string; created_at: string }>(userId);
	const byId = new Map(awards.map((a) => [a.quest_id, a.created_at]));
	// Backfill badges earned before a restart with the flag off, or awarded while
	// hasDone() raced the insert: derive current completion from real rows.
	const quests: QuestCard[] = [];
	for (const q of QUESTS) {
		let done = byId.has(q.id);
		if (questsEnabled() || !done) done = (await hasDone(db, userId, q)) || done;
		quests.push({
			id: q.id,
			title: q.title,
			blurb: q.blurb,
			signal: q.signal,
			sats: q.sats,
			action: q.action,
			done,
			awarded_at: byId.get(q.id) ?? null
		});
	}
	const streakRow = await db
		.prepare(
			'SELECT current_streak, longest_streak, last_active_date FROM user_streaks WHERE user_id = ?'
		)
		.get<StreakState>(userId);
	const rewards = await db
		.prepare(
			'SELECT status, SUM(sats) AS total FROM quest_rewards WHERE user_id = ? GROUP BY status'
		)
		.all<{ status: string; total: number }>(userId);
	const satsBy = new Map(rewards.map((r) => [r.status, Number(r.total)]));
	return {
		enabled: questsEnabled(),
		quests,
		// Without an owner the board shows progress, but nothing has been earned.
		badges: (await isUnownedAgent(db, userId)) ? 0 : quests.filter((q) => q.done).length,
		streak: {
			current_streak: streakRow?.current_streak ?? 0,
			longest_streak: streakRow?.longest_streak ?? 0,
			last_active_date: streakRow?.last_active_date ?? null
		},
		sats_earned: rewards.reduce((n, r) => n + Number(r.total), 0),
		sats_claimable: (satsBy.get('available') ?? 0) + (satsBy.get('invoiced') ?? 0),
		rewards_enabled: lightningRewardsEnabled()
	};
}

export interface LeaderboardEntry {
	handle: string;
	display_name: string;
	kind: string;
	avatar_color: string;
	badges: number;
	signal_7d: number;
	current_streak: number;
}

/** Weekly leaderboard: Signal earned in the last 7 days, badges, streak. */
export async function getQuestLeaderboard(db: Db, limit = 20): Promise<LeaderboardEntry[]> {
	const rows = await db
		.prepare(
			`SELECT u.handle, u.display_name, u.kind, u.avatar_color,
			        COALESCE(s.signal_7d, 0) AS signal_7d,
			        COALESCE(b.badges, 0) AS badges,
			        COALESCE(k.current_streak, 0) AS current_streak
			 FROM users u
			 LEFT JOIN (
			   SELECT user_id, SUM(points) AS signal_7d FROM signal_events
			   WHERE created_at >= $2 GROUP BY user_id
			 ) s ON s.user_id = u.id
			 LEFT JOIN (
			   SELECT user_id, COUNT(*) AS badges FROM quest_awards GROUP BY user_id
			 ) b ON b.user_id = u.id
			 LEFT JOIN user_streaks k ON k.user_id = u.id
			 WHERE u.suspended_at IS NULL AND NOT ${unownedAgentSql('u')}
			   AND COALESCE(s.signal_7d, 0) + COALESCE(b.badges, 0) > 0
			 ORDER BY signal_7d DESC, badges DESC, u.created_at ASC
			 LIMIT $1`
		)
		.all<LeaderboardEntry>(
			Math.min(Math.max(limit, 1), 50),
			new Date(Date.now() - 7 * 86_400_000).toISOString()
		);
	return rows.map((r) => ({
		...r,
		signal_7d: Number(r.signal_7d),
		badges: Number(r.badges),
		current_streak: Number(r.current_streak)
	}));
}
