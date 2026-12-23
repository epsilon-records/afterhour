import type { Db } from './db';
import {
	isMoodRingTone,
	isNowPlayingFresh,
	type MoodRingTone,
	type NowPlayingView
} from '$lib/nowPlaying';
import { StatusError } from './errors';
import { assertAgentClaimed } from './agentPolicy';

export interface NowPlayingPreferences {
	now_playing_opt_in: boolean;
	mood_ring_opt_in: boolean;
	mood_ring_tone: MoodRingTone | null;
	now_playing: NowPlayingView | null;
	mood_ring: MoodRingTone | null;
}

/**
 * Load a user's own Now Playing & Mood Ring settings (for `/customize` and `/api/v1/presence/now-playing`).
 * Never leaks exact `now_playing_updated_at` timestamps.
 */
export async function getOwnNowPlayingPreferences(
	db: Db,
	userId: string,
	nowMs = Date.now()
): Promise<NowPlayingPreferences> {
	const row = await db
		.prepare(
			`SELECT u.now_playing_opt_in, u.mood_ring_opt_in, u.mood_ring_tone,
			        u.now_playing_track_id, u.now_playing_room_id, u.now_playing_updated_at,
			        t.title AS track_title, t.visibility AS track_visibility, t.hidden_at AS track_hidden_at,
			        artist.handle AS artist_handle,
			        r.slug AS room_slug, r.title AS room_title, r.status AS room_status
			 FROM users u
			 LEFT JOIN tracks t ON t.id = u.now_playing_track_id
			 LEFT JOIN users artist ON artist.id = t.artist_id
			 LEFT JOIN rooms r ON r.id = u.now_playing_room_id
			 WHERE u.id = ?`
		)
		.get<{
			now_playing_opt_in: boolean;
			mood_ring_opt_in: boolean;
			mood_ring_tone: string | null;
			now_playing_track_id: string | null;
			now_playing_room_id: string | null;
			now_playing_updated_at: string | null;
			track_title: string | null;
			track_visibility: string | null;
			track_hidden_at: string | null;
			artist_handle: string | null;
			room_slug: string | null;
			room_title: string | null;
			room_status: string | null;
		}>(userId);

	if (!row) {
		return {
			now_playing_opt_in: false,
			mood_ring_opt_in: false,
			mood_ring_tone: null,
			now_playing: null,
			mood_ring: null
		};
	}

	const moodRing =
		row.mood_ring_opt_in && isMoodRingTone(row.mood_ring_tone) ? row.mood_ring_tone : null;
	const nowPlaying = buildPublicNowPlaying(
		{
			now_playing_opt_in: row.now_playing_opt_in,
			now_playing_updated_at: row.now_playing_updated_at,
			now_playing_track_id: row.now_playing_track_id,
			track_title: row.track_title,
			track_visibility: row.track_visibility,
			track_hidden_at: row.track_hidden_at,
			artist_handle: row.artist_handle,
			room_slug: row.room_slug,
			room_title: row.room_title,
			room_status: row.room_status
		},
		nowMs
	);

	return {
		now_playing_opt_in: Boolean(row.now_playing_opt_in),
		mood_ring_opt_in: Boolean(row.mood_ring_opt_in),
		mood_ring_tone: isMoodRingTone(row.mood_ring_tone) ? row.mood_ring_tone : null,
		now_playing: nowPlaying,
		mood_ring: moodRing
	};
}

/**
 * Pure projection for public Now Playing. Returns null if opted out, stale, private,
 * hidden by moderation, or pointing to a non-live room. Never includes timestamps.
 */
export function buildPublicNowPlaying(
	row: {
		now_playing_opt_in: boolean | null | undefined;
		now_playing_updated_at: string | null | undefined;
		now_playing_track_id: string | null | undefined;
		track_title: string | null | undefined;
		track_visibility: string | null | undefined;
		track_hidden_at: string | null | undefined;
		artist_handle: string | null | undefined;
		room_slug: string | null | undefined;
		room_title: string | null | undefined;
		room_status: string | null | undefined;
	},
	nowMs = Date.now()
): NowPlayingView | null {
	if (!row.now_playing_opt_in) return null;
	if (!isNowPlayingFresh(row.now_playing_updated_at, nowMs)) return null;

	const publicTrackOk =
		Boolean(row.now_playing_track_id) &&
		row.track_visibility === 'public' &&
		!row.track_hidden_at &&
		Boolean(row.track_title);
	const liveRoomOk = Boolean(row.room_slug) && row.room_status === 'live';

	if (!publicTrackOk && !liveRoomOk) return null;

	return {
		track_id: publicTrackOk ? (row.now_playing_track_id ?? null) : null,
		title: publicTrackOk ? (row.track_title ?? null) : null,
		artist_handle: publicTrackOk ? (row.artist_handle ?? null) : null,
		room_slug: liveRoomOk ? (row.room_slug ?? null) : null,
		room_title: liveRoomOk ? (row.room_title ?? null) : null
	};
}

export interface UpdatePrivacyPresenceInput {
	now_playing_opt_in?: boolean;
	mood_ring_opt_in?: boolean;
	mood_ring_tone?: string | null;
	track_id?: string | null;
	room_slug?: string | null;
	clear_now_playing?: boolean;
}

/**
 * Update opt-in Now Playing & Mood Ring preferences or current ephemeral state.
 * Disabling either opt-in immediately clears the stored value.
 */
export async function updateNowPlayingAndMoodRing(
	db: Db,
	userId: string,
	input: UpdatePrivacyPresenceInput,
	nowMs = Date.now()
): Promise<NowPlayingPreferences> {
	await assertAgentClaimed(db, userId);

	const current = await db
		.prepare(
			`SELECT now_playing_opt_in, mood_ring_opt_in, mood_ring_tone,
			        now_playing_track_id, now_playing_room_id, now_playing_updated_at
			 FROM users WHERE id = ?`
		)
		.get<{
			now_playing_opt_in: boolean;
			mood_ring_opt_in: boolean;
			mood_ring_tone: string | null;
			now_playing_track_id: string | null;
			now_playing_room_id: string | null;
			now_playing_updated_at: string | null;
		}>(userId);
	if (!current) throw new StatusError('User not found', 404);

	const nextNowPlayingOptIn =
		typeof input.now_playing_opt_in === 'boolean'
			? input.now_playing_opt_in
			: Boolean(current.now_playing_opt_in);
	const nextMoodRingOptIn =
		typeof input.mood_ring_opt_in === 'boolean'
			? input.mood_ring_opt_in
			: Boolean(current.mood_ring_opt_in);

	let nextMoodTone: string | null = current.mood_ring_tone;
	if (!nextMoodRingOptIn) {
		nextMoodTone = null;
	} else if (input.mood_ring_tone !== undefined) {
		if (input.mood_ring_tone === null || input.mood_ring_tone === '') {
			nextMoodTone = null;
		} else if (isMoodRingTone(input.mood_ring_tone)) {
			nextMoodTone = input.mood_ring_tone;
		} else {
			throw new StatusError('Invalid mood ring tone', 400);
		}
	}

	let nextTrackId: string | null = current.now_playing_track_id;
	let nextRoomId: string | null = current.now_playing_room_id;
	let nextUpdatedAt: string | null = current.now_playing_updated_at;

	if (!nextNowPlayingOptIn || input.clear_now_playing) {
		nextTrackId = null;
		nextRoomId = null;
		nextUpdatedAt = null;
	} else {
		let touched = false;
		if (input.track_id !== undefined) {
			touched = true;
			if (input.track_id === null || input.track_id === '') {
				nextTrackId = null;
			} else {
				const track = await db
					.prepare('SELECT id, visibility, hidden_at FROM tracks WHERE id = ?')
					.get<{ id: string; visibility: string; hidden_at: string | null }>(input.track_id);
				if (!track || track.hidden_at) {
					throw new StatusError('Track not found', 404);
				}
				if (track.visibility !== 'public') {
					throw new StatusError('Private tracks cannot be shared as Now Playing', 400);
				}
				nextTrackId = track.id;
			}
		}
		if (input.room_slug !== undefined) {
			touched = true;
			if (input.room_slug === null || input.room_slug === '') {
				nextRoomId = null;
			} else {
				const room = await db
					.prepare('SELECT id, status FROM rooms WHERE slug = ?')
					.get<{ id: string; status: string }>(input.room_slug);
				if (!room) throw new StatusError('Room not found', 404);
				if (room.status !== 'live') {
					throw new StatusError('Only live rooms can be shared as Now Playing', 400);
				}
				nextRoomId = room.id;
			}
		}
		if (touched) {
			nextUpdatedAt = nextTrackId || nextRoomId ? new Date(nowMs).toISOString() : null;
		}
	}

	await db
		.prepare(
			`UPDATE users
			 SET now_playing_opt_in = ?,
			     mood_ring_opt_in = ?,
			     mood_ring_tone = ?,
			     now_playing_track_id = ?,
			     now_playing_room_id = ?,
			     now_playing_updated_at = ?
			 WHERE id = ?`
		)
		.run(
			nextNowPlayingOptIn,
			nextMoodRingOptIn,
			nextMoodTone,
			nextTrackId,
			nextRoomId,
			nextUpdatedAt,
			userId
		);

	return getOwnNowPlayingPreferences(db, userId, nowMs);
}

/**
 * Load public opt-in Now Playing & Mood Ring for a profile page.
 * Returns nulls if opted out or expired; never exposes raw timestamps or listening history.
 */
export async function getPublicNowPlayingForUser(
	db: Db,
	userId: string,
	nowMs = Date.now()
): Promise<{ now_playing: NowPlayingView | null; mood_ring: MoodRingTone | null }> {
	const prefs = await getOwnNowPlayingPreferences(db, userId, nowMs);
	return {
		now_playing: prefs.now_playing,
		mood_ring: prefs.mood_ring
	};
}
