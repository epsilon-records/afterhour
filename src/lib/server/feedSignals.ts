import type { Db } from './db';
import { isUnownedAgent } from './agentPolicy';
import type { PlayOutcome } from '$lib/player';

/**
 * Anonymous daily totals used by For You ranking. The "count once per day" memory is
 * process-local and never persisted, so the database cannot say who saw or heard what.
 */
export const SIGNAL_WINDOW_DAYS = 14;
/** Totals stay one day longer than they count, so a feed someone is paging through keeps them. */
export const SIGNAL_RETENTION_DAYS = SIGNAL_WINDOW_DAYS + 1;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_REMEMBERED = 200_000;

const counted = new Set<string>();
let countedDay = '';

export function dayKey(ms: number): string {
	return new Date(ms).toISOString().slice(0, 10);
}

export function resetFeedSignalMemory(): void {
	counted.clear();
	countedDay = '';
}

function firstToday(key: string): boolean {
	if (counted.has(key)) return false;
	if (counted.size >= MAX_REMEMBERED) counted.clear();
	counted.add(key);
	return true;
}

/** On the first write of each day, forget yesterday's visitors and drop expired totals. */
async function rollDay(db: Db, now: number): Promise<string> {
	const day = dayKey(now);
	if (day !== countedDay) {
		countedDay = day;
		counted.clear();
		await db
			.prepare('DELETE FROM feed_signal_daily WHERE day < ?')
			.run(dayKey(now - SIGNAL_RETENTION_DAYS * DAY_MS));
	}
	return day;
}

/** Count recommendations shown to a signed-in viewer, once per viewer, item and day. */
export async function recordImpressions(
	db: Db,
	viewerId: string,
	items: { type: string; id: string }[],
	now = Date.now()
): Promise<void> {
	const day = await rollDay(db, now);
	const fresh = items
		.filter((item) => firstToday(`seen|${viewerId}|${item.type}|${item.id}`))
		// A fixed lock order keeps concurrent upserts from deadlocking.
		.sort((a, b) => (`${a.type}:${a.id}` < `${b.type}:${b.id}` ? -1 : 1));
	if (!fresh.length) return;
	await db
		.prepare(
			`INSERT INTO feed_signal_daily (item_type, item_id, day, impressions)
			 SELECT x.item_type, x.item_id, ?::text, 1
			 FROM unnest(?::text[], ?::text[]) AS x(item_type, item_id)
			 ON CONFLICT (item_type, item_id, day)
			 DO UPDATE SET impressions = feed_signal_daily.impressions + 1`
		)
		.run(
			day,
			fresh.map((item) => item.type),
			fresh.map((item) => item.id)
		);
}

/**
 * Count a completed or skipped listen, once per listener, track and day.
 * `listenerKey` is only held in memory. Artists cannot count towards their own tracks.
 */
export async function recordPlayOutcome(
	db: Db,
	trackId: string,
	outcome: PlayOutcome,
	listener: { key: string; userId?: string | null },
	now = Date.now()
): Promise<boolean> {
	const track = await db
		.prepare(
			`SELECT t.artist_id FROM tracks t JOIN users u ON u.id = t.artist_id
			 WHERE t.id = ? AND t.visibility = 'public' AND t.hidden_at IS NULL AND u.suspended_at IS NULL`
		)
		.get<{ artist_id: string }>(trackId);
	if (!track) throw new Error('Track not found');
	if (listener.userId === track.artist_id) return false;
	if (listener.userId && (await isUnownedAgent(db, listener.userId))) return false;
	const day = await rollDay(db, now);
	if (!firstToday(`heard|${listener.key}|${trackId}`)) return false;
	const column = outcome === 'complete' ? 'completes' : 'skips';
	await db
		.prepare(
			`INSERT INTO feed_signal_daily (item_type, item_id, day, ${column}) VALUES ('track', ?, ?, 1)
			 ON CONFLICT (item_type, item_id, day)
			 DO UPDATE SET ${column} = feed_signal_daily.${column} + 1`
		)
		.run(trackId, day);
	return true;
}
