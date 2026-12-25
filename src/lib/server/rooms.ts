import { randomUUID } from 'node:crypto';
import type { Db } from './db';
import type {
	RoomListenerView,
	RoomMessageView,
	RoomPlaybackTrack,
	RoomPlaybackView,
	RoomQueueItemView,
	RoomReactionSummary,
	RoomStateView,
	RoomView
} from '$lib/types';
import {
	computePlaybackPosition,
	isRoomReactionKey,
	ROOM_REACTIONS,
	sanitizeArchiveUrl,
	slugifyRoomTitle
} from '$lib/rooms';
import { presenceFrom } from '$lib/presence';
import { isMoodRingTone } from '$lib/nowPlaying';
import { assertAgentClaimed } from './agentPolicy';
import { notBlockedSql } from './blocks';
import { StatusError } from './errors';
import { validateBody } from './social';
import { recordQuestAction } from './quest';

export const ROOM_CHAT_MAX_LENGTH = 500;
export const ROOM_CHAT_HISTORY_LIMIT = 60;
export const ROOM_REACTION_WINDOW_MINUTES = 30;
export const ROOM_MAX_QUEUE_SIZE = 50;
export const ROOM_MIN_CAPACITY = 2;
export const ROOM_MAX_CAPACITY = 500;

type RoomEventListener = () => void;
const roomSubscribers = new Map<string, Set<RoomEventListener>>();

/** Notify in-process SSE subscribers that a room's state changed. */
export function notifyRoomUpdate(roomSlug: string): void {
	const set = roomSubscribers.get(roomSlug);
	if (!set) return;
	for (const fn of set) {
		try {
			fn();
		} catch {
			// Ignore disconnected listeners.
		}
	}
}

/** Subscribe to in-process room state notifications. Returns an unsubscribe function. */
export function subscribeRoomUpdates(roomSlug: string, listener: RoomEventListener): () => void {
	let set = roomSubscribers.get(roomSlug);
	if (!set) {
		set = new Set();
		roomSubscribers.set(roomSlug, set);
	}
	set.add(listener);
	return () => {
		const current = roomSubscribers.get(roomSlug);
		if (!current) return;
		current.delete(listener);
		if (current.size === 0) roomSubscribers.delete(roomSlug);
	};
}

function nowIso(nowMs = Date.now()): string {
	return new Date(nowMs).toISOString();
}

function parseIsoOrDefault(raw: unknown, fallback: string, field: string): string {
	if (raw === undefined || raw === null || raw === '') return fallback;
	if (typeof raw !== 'string') throw new StatusError(`${field} must be an ISO timestamp`, 400);
	const ms = Date.parse(raw);
	if (!Number.isFinite(ms)) throw new StatusError(`${field} must be a valid ISO timestamp`, 400);
	return new Date(ms).toISOString();
}

function parseOptionalIso(raw: unknown, field: string): string | null {
	if (raw === undefined || raw === null || raw === '') return null;
	if (typeof raw !== 'string') throw new StatusError(`${field} must be an ISO timestamp`, 400);
	const ms = Date.parse(raw);
	if (!Number.isFinite(ms)) throw new StatusError(`${field} must be a valid ISO timestamp`, 400);
	return new Date(ms).toISOString();
}

export interface CreateRoomInput {
	title: unknown;
	description?: unknown;
	scene_slug?: unknown;
	starts_at?: unknown;
	scheduled_end_at?: unknown;
	capacity?: unknown;
	is_radio?: unknown;
	episode_number?: unknown;
	status?: unknown;
	slug?: unknown;
	archive_note?: unknown;
	archive_url?: unknown;
}

/** Create a live/upcoming listening room or scheduled Scene Radio show (human or claimed agent host). */
export async function createRoom(
	db: Db,
	hostId: string,
	input: CreateRoomInput,
	nowMs = Date.now()
): Promise<RoomView> {
	await assertAgentClaimed(db, hostId);

	const title = validateBody(input.title, 120);
	const description =
		input.description !== undefined && input.description !== null && input.description !== ''
			? validateBody(input.description, 1000)
			: '';

	let sceneId: string | null = null;
	if (typeof input.scene_slug === 'string' && input.scene_slug.trim()) {
		const slug = input.scene_slug.trim().toLowerCase().replace(/^#/, '');
		const scene = await db
			.prepare('SELECT id FROM scenes WHERE slug = ?')
			.get<{ id: string }>(slug);
		if (!scene) throw new StatusError(`Scene #${slug} not found`, 404);
		sceneId = scene.id;
	}

	const isRadio = input.is_radio === true;
	const createdAt = nowIso(nowMs);
	const startsAt = parseIsoOrDefault(input.starts_at, createdAt, 'starts_at');
	const scheduledEndAt = parseOptionalIso(input.scheduled_end_at, 'scheduled_end_at');
	if (scheduledEndAt && Date.parse(scheduledEndAt) <= Date.parse(startsAt)) {
		throw new StatusError('scheduled_end_at must be after starts_at', 400);
	}

	let status: 'upcoming' | 'live' = 'upcoming';
	if (input.status === 'live') status = 'live';
	else if (input.status !== undefined && input.status !== null && input.status !== 'upcoming') {
		throw new StatusError('Initial room status must be "upcoming" or "live"', 400);
	}

	let capacity = 50;
	if (input.capacity !== undefined && input.capacity !== null && input.capacity !== '') {
		const parsed = Number(input.capacity);
		if (!Number.isInteger(parsed) || parsed < ROOM_MIN_CAPACITY || parsed > ROOM_MAX_CAPACITY) {
			throw new StatusError(
				`Capacity must be an integer between ${ROOM_MIN_CAPACITY} and ${ROOM_MAX_CAPACITY}`,
				400
			);
		}
		capacity = parsed;
	}

	let episodeNumber: number | null = null;
	if (
		input.episode_number !== undefined &&
		input.episode_number !== null &&
		input.episode_number !== ''
	) {
		const parsed = Number(input.episode_number);
		if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100000) {
			throw new StatusError('episode_number must be a positive integer', 400);
		}
		episodeNumber = parsed;
	}

	const archiveNote =
		input.archive_note !== undefined && input.archive_note !== null && input.archive_note !== ''
			? validateBody(input.archive_note, 500)
			: null;
	const archiveUrl = sanitizeArchiveUrl(input.archive_url);

	const baseSlug =
		typeof input.slug === 'string' && input.slug.trim()
			? slugifyRoomTitle(input.slug)
			: slugifyRoomTitle(title);
	const existing = await db.prepare('SELECT 1 FROM rooms WHERE slug = ?').get(baseSlug);
	const slug = existing ? `${baseSlug}-${randomUUID().slice(0, 6)}` : baseSlug;

	const id = (isRadio ? 'rad_' : 'rm_') + randomUUID().slice(0, 12);
	await db
		.prepare(
			`INSERT INTO rooms
			 (id, slug, title, description, host_id, scene_id, starts_at, scheduled_end_at, status,
			  capacity, is_radio, episode_number, archive_note, archive_url,
			  current_track_id, is_playing, position_seconds, playback_updated_at, playback_revision, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, FALSE, 0, ?, 0, ?)`
		)
		.run(
			id,
			slug,
			title,
			description,
			hostId,
			sceneId,
			startsAt,
			scheduledEndAt,
			status,
			capacity,
			isRadio,
			episodeNumber,
			archiveNote,
			archiveUrl,
			createdAt,
			createdAt
		);

	// Seat the host automatically so they are immediately present in the room.
	await db
		.prepare(
			'INSERT INTO room_listeners (room_id, user_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING'
		)
		.run(id, hostId, createdAt);

	const created = await getRoomViewBySlug(db, slug);
	if (!created) throw new StatusError('Room creation failed', 500);
	return created;
}

const ROOM_SELECT_SQL = `
	SELECT r.id, r.slug, r.title, r.description, r.host_id, r.starts_at, r.scheduled_end_at,
	       r.ended_at, r.status, r.capacity, r.is_radio, r.episode_number,
	       r.archive_note, r.archive_url, r.playback_revision,
	       scene.slug AS scene_slug,
	       u.handle AS host_handle, u.display_name AS host_display_name, u.kind AS host_kind,
	       (SELECT COUNT(*) FROM room_listeners l
	        JOIN users lu ON lu.id = l.user_id
	        WHERE l.room_id = r.id AND lu.suspended_at IS NULL) AS listener_count
	FROM rooms r
	JOIN users u ON u.id = r.host_id
	LEFT JOIN scenes scene ON scene.id = r.scene_id`;

function hydrateRoomView(row: Record<string, unknown>): RoomView {
	return {
		id: String(row.id),
		slug: String(row.slug),
		title: String(row.title),
		description: String(row.description ?? ''),
		host_id: String(row.host_id),
		host_handle: String(row.host_handle),
		host_display_name: String(row.host_display_name),
		host_kind: row.host_kind === 'agent' ? 'agent' : 'human',
		starts_at: String(row.starts_at),
		scheduled_end_at: (row.scheduled_end_at as string | null) ?? null,
		ended_at: (row.ended_at as string | null) ?? null,
		status: String(row.status),
		capacity: Number(row.capacity),
		listener_count: Number(row.listener_count ?? 0),
		scene_slug: (row.scene_slug as string | null) ?? null,
		is_radio: Boolean(row.is_radio),
		episode_number:
			row.episode_number !== null && row.episode_number !== undefined
				? Number(row.episode_number)
				: null,
		archive_note: (row.archive_note as string | null) ?? null,
		archive_url: (row.archive_url as string | null) ?? null,
		playback_revision: Number(row.playback_revision ?? 0)
	};
}

export async function getRoomViewBySlug(db: Db, slug: string): Promise<RoomView | null> {
	const row = await db
		.prepare(`${ROOM_SELECT_SQL} WHERE r.slug = ?`)
		.get<Record<string, unknown>>(slug);
	return row ? hydrateRoomView(row) : null;
}

export interface ListRoomsFilter {
	isRadio?: boolean;
	status?: 'live' | 'upcoming' | 'ended';
	sceneSlug?: string;
	limit?: number;
}

export async function listRoomsFiltered(db: Db, filter: ListRoomsFilter = {}): Promise<RoomView[]> {
	const where: string[] = [];
	const params: unknown[] = [];

	if (filter.isRadio !== undefined) {
		where.push('r.is_radio = ?');
		params.push(filter.isRadio);
	}
	if (filter.status) {
		where.push('r.status = ?');
		params.push(filter.status);
	}
	if (filter.sceneSlug) {
		where.push('scene.slug = ?');
		params.push(filter.sceneSlug.trim().toLowerCase().replace(/^#/, ''));
	}

	const limit = Math.max(1, Math.min(100, filter.limit ?? 50));
	const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
	const rows = await db
		.prepare(
			`${ROOM_SELECT_SQL} ${clause}
			 ORDER BY CASE r.status WHEN 'live' THEN 0 WHEN 'upcoming' THEN 1 ELSE 2 END,
			          CASE WHEN r.status = 'ended' THEN COALESCE(r.ended_at, r.starts_at) END DESC,
			          r.starts_at ASC
			 LIMIT ?`
		)
		.all<Record<string, unknown>>(...params, limit);
	return rows.map(hydrateRoomView);
}

/** Convenience loader for Scene Radio page (live, upcoming, and archive). */
export async function listSceneRadioSchedule(
	db: Db,
	sceneSlug?: string
): Promise<{ live: RoomView[]; upcoming: RoomView[]; archive: RoomView[] }> {
	const all = await listRoomsFiltered(db, {
		isRadio: true,
		sceneSlug,
		limit: 100
	});
	return {
		live: all.filter((r) => r.status === 'live'),
		upcoming: all.filter((r) => r.status === 'upcoming'),
		archive: all.filter((r) => r.status === 'ended')
	};
}

export async function setRoomMembership(
	db: Db,
	roomSlug: string,
	userId: string,
	action: 'join' | 'leave',
	nowMs = Date.now()
): Promise<{ joined: boolean; listener_count: number }> {
	await assertAgentClaimed(db, userId);

	const room = await db
		.prepare('SELECT id, slug, capacity, status FROM rooms WHERE slug = ?')
		.get<{ id: string; slug: string; capacity: number; status: string }>(roomSlug);
	if (!room) throw new StatusError('Room not found', 404);

	if (action === 'leave') {
		await db
			.prepare('DELETE FROM room_listeners WHERE room_id = ? AND user_id = ?')
			.run(room.id, userId);
	} else {
		const existing = await db
			.prepare('SELECT 1 FROM room_listeners WHERE room_id = ? AND user_id = ?')
			.get(room.id, userId);
		if (!existing) {
			const countRow = await db
				.prepare(
					`SELECT COUNT(*) AS count FROM room_listeners l
					 JOIN users u ON u.id = l.user_id
					 WHERE l.room_id = ? AND u.suspended_at IS NULL`
				)
				.get<{ count: number }>(room.id);
			if (Number(countRow?.count ?? 0) >= room.capacity) {
				throw new StatusError('Room is at capacity', 409);
			}
			await db
				.prepare(
					'INSERT INTO room_listeners (room_id, user_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING'
				)
				.run(room.id, userId, nowIso(nowMs));
		}
		await recordQuestAction(db, userId, 'room', room.id);
	}

	const countRow = await db
		.prepare(
			`SELECT COUNT(*) AS count FROM room_listeners l
			 JOIN users u ON u.id = l.user_id
			 WHERE l.room_id = ? AND u.suspended_at IS NULL`
		)
		.get<{ count: number }>(room.id);
	notifyRoomUpdate(room.slug);
	return { joined: action === 'join', listener_count: Number(countRow?.count ?? 0) };
}

async function requireHostRoom(db: Db, roomSlug: string, actorId: string) {
	await assertAgentClaimed(db, actorId);
	const room = await db
		.prepare(
			`SELECT r.id, r.slug, r.host_id, r.status, r.current_track_id,
			        r.is_playing, r.position_seconds, r.playback_updated_at, r.playback_revision,
			        t.duration_seconds AS current_duration
			 FROM rooms r
			 LEFT JOIN tracks t ON t.id = r.current_track_id
			 WHERE r.slug = ?`
		)
		.get<{
			id: string;
			slug: string;
			host_id: string;
			status: string;
			current_track_id: string | null;
			is_playing: boolean;
			position_seconds: number;
			playback_updated_at: string | null;
			playback_revision: number;
			current_duration: number | null;
		}>(roomSlug);
	if (!room) throw new StatusError('Room not found', 404);
	if (room.host_id !== actorId) {
		throw new StatusError('Only the room host can control playback', 403);
	}
	return room;
}

export type PlaybackControlInput =
	| { action: 'play'; track_id?: string | null; position_seconds?: number }
	| { action: 'pause' }
	| { action: 'seek'; position_seconds: number }
	| { action: 'next' }
	| { action: 'start' }
	| { action: 'end'; archive_note?: string | null; archive_url?: string | null };

/** Apply a host-authorized, server-authoritative playback mutation. */
export async function controlRoomPlayback(
	db: Db,
	roomSlug: string,
	actorId: string,
	input: PlaybackControlInput,
	nowMs = Date.now()
): Promise<RoomPlaybackView> {
	const room = await requireHostRoom(db, roomSlug, actorId);
	const ts = nowIso(nowMs);
	const currentPos = computePlaybackPosition({
		is_playing: Boolean(room.is_playing),
		position_seconds: Number(room.position_seconds ?? 0),
		playback_updated_at: room.playback_updated_at,
		duration_seconds: room.current_duration,
		nowMs
	});

	if (input.action === 'start') {
		await db
			.prepare(
				`UPDATE rooms
				 SET status = 'live', ended_at = NULL, playback_updated_at = ?, playback_revision = playback_revision + 1
				 WHERE id = ?`
			)
			.run(ts, room.id);
	} else if (input.action === 'end') {
		const archiveNote =
			input.archive_note !== undefined && input.archive_note !== null && input.archive_note !== ''
				? validateBody(input.archive_note, 500)
				: null;
		const archiveUrl = sanitizeArchiveUrl(input.archive_url);
		await db
			.prepare(
				`UPDATE rooms
				 SET status = 'ended',
				     ended_at = ?,
				     is_playing = FALSE,
				     position_seconds = ?,
				     playback_updated_at = ?,
				     archive_note = COALESCE(?, archive_note),
				     archive_url = COALESCE(?, archive_url),
				     playback_revision = playback_revision + 1
				 WHERE id = ?`
			)
			.run(ts, currentPos, ts, archiveNote, archiveUrl, room.id);
	} else if (input.action === 'pause') {
		await db
			.prepare(
				`UPDATE rooms
				 SET is_playing = FALSE,
				     position_seconds = ?,
				     playback_updated_at = ?,
				     playback_revision = playback_revision + 1
				 WHERE id = ?`
			)
			.run(currentPos, ts, room.id);
	} else if (input.action === 'seek') {
		const rawPos = Number(input.position_seconds);
		if (!Number.isFinite(rawPos) || rawPos < 0) {
			throw new StatusError('position_seconds must be a non-negative number', 400);
		}
		const clamped =
			typeof room.current_duration === 'number' && room.current_duration > 0
				? Math.min(rawPos, room.current_duration)
				: rawPos;
		await db
			.prepare(
				`UPDATE rooms
				 SET position_seconds = ?,
				     playback_updated_at = ?,
				     playback_revision = playback_revision + 1
				 WHERE id = ?`
			)
			.run(Math.round(clamped * 100) / 100, ts, room.id);
	} else if (input.action === 'play') {
		if (room.status === 'ended') {
			throw new StatusError('Cannot resume playback in an ended room', 409);
		}
		let trackId = room.current_track_id;
		let duration = room.current_duration;
		let position =
			input.position_seconds !== undefined && Number.isFinite(Number(input.position_seconds))
				? Math.max(0, Number(input.position_seconds))
				: currentPos;

		if (input.track_id) {
			const track = await db
				.prepare('SELECT id, visibility, hidden_at, duration_seconds FROM tracks WHERE id = ?')
				.get<{
					id: string;
					visibility: string;
					hidden_at: string | null;
					duration_seconds: number | null;
				}>(input.track_id);
			if (!track || track.hidden_at) throw new StatusError('Track not found', 404);
			if (track.visibility !== 'public') {
				throw new StatusError('Only public tracks can be played in a listening room', 400);
			}
			trackId = track.id;
			duration = track.duration_seconds;
			if (input.position_seconds === undefined) position = 0;
		} else if (!trackId) {
			// If no track loaded yet, automatically start the first queued track.
			const nextQueued = await db
				.prepare(
					`SELECT q.id, q.track_id, t.duration_seconds
					 FROM room_queue_items q
					 JOIN tracks t ON t.id = q.track_id
					 WHERE q.room_id = ? AND q.played_at IS NULL AND t.visibility = 'public' AND t.hidden_at IS NULL
					 ORDER BY q.position ASC, q.created_at ASC LIMIT 1`
				)
				.get<{ id: string; track_id: string; duration_seconds: number | null }>(room.id);
			if (!nextQueued) {
				throw new StatusError('Queue is empty; add a track first', 400);
			}
			trackId = nextQueued.track_id;
			duration = nextQueued.duration_seconds;
			position = 0;
			await db
				.prepare('UPDATE room_queue_items SET played_at = ? WHERE id = ?')
				.run(ts, nextQueued.id);
		}

		const clamped =
			typeof duration === 'number' && duration > 0 ? Math.min(position, duration) : position;
		await db
			.prepare(
				`UPDATE rooms
				 SET status = CASE WHEN status = 'upcoming' THEN 'live' ELSE status END,
				     current_track_id = ?,
				     is_playing = TRUE,
				     position_seconds = ?,
				     playback_updated_at = ?,
				     playback_revision = playback_revision + 1
				 WHERE id = ?`
			)
			.run(trackId, Math.round(clamped * 100) / 100, ts, room.id);
	} else if (input.action === 'next') {
		if (room.status === 'ended') {
			throw new StatusError('Cannot advance playback in an ended room', 409);
		}
		const nextQueued = await db
			.prepare(
				`SELECT q.id, q.track_id
				 FROM room_queue_items q
				 JOIN tracks t ON t.id = q.track_id
				 WHERE q.room_id = ? AND q.played_at IS NULL AND t.visibility = 'public' AND t.hidden_at IS NULL
				 ORDER BY q.position ASC, q.created_at ASC LIMIT 1`
			)
			.get<{ id: string; track_id: string }>(room.id);

		if (!nextQueued) {
			await db
				.prepare(
					`UPDATE rooms
					 SET current_track_id = NULL,
					     is_playing = FALSE,
					     position_seconds = 0,
					     playback_updated_at = ?,
					     playback_revision = playback_revision + 1
					 WHERE id = ?`
				)
				.run(ts, room.id);
		} else {
			await db
				.prepare('UPDATE room_queue_items SET played_at = ? WHERE id = ?')
				.run(ts, nextQueued.id);
			await db
				.prepare(
					`UPDATE rooms
					 SET status = CASE WHEN status = 'upcoming' THEN 'live' ELSE status END,
					     current_track_id = ?,
					     is_playing = TRUE,
					     position_seconds = 0,
					     playback_updated_at = ?,
					     playback_revision = playback_revision + 1
					 WHERE id = ?`
				)
				.run(nextQueued.track_id, ts, room.id);
		}
	} else {
		throw new StatusError('Invalid playback action', 400);
	}

	notifyRoomUpdate(room.slug);
	return getRoomPlayback(db, room.id, nowMs);
}

async function getRoomPlayback(
	db: Db,
	roomId: string,
	nowMs = Date.now()
): Promise<RoomPlaybackView> {
	const row = await db
		.prepare(
			`SELECT r.is_playing, r.position_seconds, r.playback_updated_at, r.playback_revision,
			        t.id AS track_id, t.title AS track_title, t.audio_key, t.artwork_key,
			        t.duration_seconds, t.visibility AS track_visibility, t.hidden_at AS track_hidden_at,
			        u.handle AS artist_handle, u.display_name AS artist_display_name
			 FROM rooms r
			 LEFT JOIN tracks t ON t.id = r.current_track_id
			 LEFT JOIN users u ON u.id = t.artist_id
			 WHERE r.id = ?`
		)
		.get<{
			is_playing: boolean;
			position_seconds: number;
			playback_updated_at: string | null;
			playback_revision: number;
			track_id: string | null;
			track_title: string | null;
			audio_key: string | null;
			artwork_key: string | null;
			duration_seconds: number | null;
			track_visibility: string | null;
			track_hidden_at: string | null;
			artist_handle: string | null;
			artist_display_name: string | null;
		}>(roomId);

	if (!row) {
		return {
			is_playing: false,
			position_seconds: 0,
			playback_updated_at: null,
			revision: 0,
			track: null,
			server_time: nowIso(nowMs)
		};
	}

	const trackOk =
		Boolean(row.track_id) &&
		row.track_visibility === 'public' &&
		!row.track_hidden_at &&
		Boolean(row.audio_key);

	const track: RoomPlaybackTrack | null = trackOk
		? {
				id: row.track_id!,
				title: row.track_title!,
				artist_handle: row.artist_handle!,
				artist_display_name: row.artist_display_name!,
				audio_key: row.audio_key!,
				artwork_key: row.artwork_key,
				duration_seconds: row.duration_seconds
			}
		: null;

	const positionSeconds = computePlaybackPosition({
		is_playing: Boolean(row.is_playing) && Boolean(track),
		position_seconds: Number(row.position_seconds ?? 0),
		playback_updated_at: row.playback_updated_at,
		duration_seconds: track?.duration_seconds ?? null,
		nowMs
	});

	return {
		is_playing: Boolean(row.is_playing) && Boolean(track),
		position_seconds: positionSeconds,
		playback_updated_at: row.playback_updated_at,
		revision: Number(row.playback_revision ?? 0),
		track,
		server_time: nowIso(nowMs)
	};
}

/** Add a public track to a room's queue. */
export async function addTrackToRoomQueue(
	db: Db,
	roomSlug: string,
	actorId: string,
	trackId: string,
	note?: unknown,
	nowMs = Date.now()
): Promise<RoomQueueItemView> {
	await assertAgentClaimed(db, actorId);

	const room = await db
		.prepare('SELECT id, slug, status FROM rooms WHERE slug = ?')
		.get<{ id: string; slug: string; status: string }>(roomSlug);
	if (!room) throw new StatusError('Room not found', 404);
	if (room.status === 'ended') {
		throw new StatusError('Cannot queue tracks in an ended room', 409);
	}

	const track = await db
		.prepare('SELECT id, visibility, hidden_at FROM tracks WHERE id = ?')
		.get<{ id: string; visibility: string; hidden_at: string | null }>(trackId);
	if (!track || track.hidden_at) throw new StatusError('Track not found', 404);
	if (track.visibility !== 'public') {
		throw new StatusError('Only public tracks can be added to a listening room queue', 400);
	}

	const pendingCount = await db
		.prepare(
			'SELECT COUNT(*) AS count FROM room_queue_items WHERE room_id = ? AND played_at IS NULL'
		)
		.get<{ count: number }>(room.id);
	if (Number(pendingCount?.count ?? 0) >= ROOM_MAX_QUEUE_SIZE) {
		throw new StatusError(`Room queue is full (max ${ROOM_MAX_QUEUE_SIZE} tracks)`, 409);
	}

	const cleanNote =
		note !== undefined && note !== null && note !== '' ? validateBody(note, 200) : null;
	const maxPosRow = await db
		.prepare(
			'SELECT COALESCE(MAX(position), -1) AS max_pos FROM room_queue_items WHERE room_id = ?'
		)
		.get<{ max_pos: number }>(room.id);
	const position = Number(maxPosRow?.max_pos ?? -1) + 1;
	const id = 'rq_' + randomUUID().slice(0, 12);
	const ts = nowIso(nowMs);

	await db.transaction(async (tx) => {
		await tx
			.prepare(
				`INSERT INTO room_queue_items (id, room_id, track_id, added_by, position, note, created_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?)`
			)
			.run(id, room.id, track.id, actorId, position, cleanNote, ts);
		await tx
			.prepare('UPDATE rooms SET playback_revision = playback_revision + 1 WHERE id = ?')
			.run(room.id);
	});

	notifyRoomUpdate(room.slug);
	const row = await db.prepare(`${QUEUE_SELECT_SQL} WHERE q.id = ?`).get<RoomQueueItemView>(id);
	if (!row) throw new StatusError('Queue item failed to load', 500);
	return row;
}

/** Remove an unplayed queue item. Allowed for the room host or the user who added it. */
export async function removeTrackFromRoomQueue(
	db: Db,
	roomSlug: string,
	actorId: string,
	itemId: string
): Promise<void> {
	await assertAgentClaimed(db, actorId);
	const room = await db
		.prepare('SELECT id, slug, host_id FROM rooms WHERE slug = ?')
		.get<{ id: string; slug: string; host_id: string }>(roomSlug);
	if (!room) throw new StatusError('Room not found', 404);

	const item = await db
		.prepare('SELECT id, added_by, played_at FROM room_queue_items WHERE id = ? AND room_id = ?')
		.get<{ id: string; added_by: string; played_at: string | null }>(itemId, room.id);
	if (!item) throw new StatusError('Queue item not found', 404);
	if (item.played_at) throw new StatusError('Played archive items cannot be removed', 409);
	if (room.host_id !== actorId && item.added_by !== actorId) {
		throw new StatusError('Only the host or the member who queued this track can remove it', 403);
	}

	await db.transaction(async (tx) => {
		await tx.prepare('DELETE FROM room_queue_items WHERE id = ?').run(item.id);
		await tx
			.prepare('UPDATE rooms SET playback_revision = playback_revision + 1 WHERE id = ?')
			.run(room.id);
	});
	notifyRoomUpdate(room.slug);
}

const QUEUE_SELECT_SQL = `
	SELECT q.id, q.room_id, q.track_id, q.position, q.note, q.played_at, q.created_at,
	       u.handle AS added_by_handle, u.display_name AS added_by_display_name, u.kind AS added_by_kind,
	       t.title, t.duration_seconds, t.audio_key,
	       artist.handle AS artist_handle, artist.display_name AS artist_display_name
	FROM room_queue_items q
	JOIN tracks t ON t.id = q.track_id
	JOIN users artist ON artist.id = t.artist_id
	JOIN users u ON u.id = q.added_by`;

/** Post a live room chat message. */
export async function postRoomMessage(
	db: Db,
	roomSlug: string,
	actorId: string,
	rawBody: unknown,
	nowMs = Date.now()
): Promise<RoomMessageView> {
	await assertAgentClaimed(db, actorId);
	const room = await db
		.prepare('SELECT id, slug, status FROM rooms WHERE slug = ?')
		.get<{ id: string; slug: string; status: string }>(roomSlug);
	if (!room) throw new StatusError('Room not found', 404);
	if (room.status === 'ended') {
		throw new StatusError('Chat is closed because this room has ended', 409);
	}

	const body = validateBody(rawBody, ROOM_CHAT_MAX_LENGTH);
	const id = 'rmg_' + randomUUID().slice(0, 12);
	const ts = nowIso(nowMs);

	await db.transaction(async (tx) => {
		await tx
			.prepare(
				'INSERT INTO room_messages (id, room_id, author_id, body, created_at) VALUES (?, ?, ?, ?, ?)'
			)
			.run(id, room.id, actorId, body, ts);
		await tx
			.prepare('UPDATE rooms SET playback_revision = playback_revision + 1 WHERE id = ?')
			.run(room.id);
	});

	notifyRoomUpdate(room.slug);

	const row = await db
		.prepare(
			`SELECT m.id, m.room_id, m.author_id, m.body, m.created_at,
			        u.handle, u.display_name, u.kind, u.avatar_color, u.avatar_url,
			        u.last_heartbeat_at, u.mood_ring_opt_in, u.mood_ring_tone
			 FROM room_messages m
			 JOIN users u ON u.id = m.author_id
			 WHERE m.id = ?`
		)
		.get<Record<string, unknown>>(id);
	if (!row) throw new StatusError('Message failed to load', 500);
	return hydrateMessageRow(row);
}

/** Host moderation: hide a live room chat message. */
export async function hideRoomMessage(
	db: Db,
	roomSlug: string,
	hostId: string,
	messageId: string,
	nowMs = Date.now()
): Promise<void> {
	const room = await requireHostRoom(db, roomSlug, hostId);
	const result = await db
		.prepare(
			'UPDATE room_messages SET hidden_at = ?, hidden_by = ? WHERE id = ? AND room_id = ? AND hidden_at IS NULL'
		)
		.run(nowIso(nowMs), hostId, messageId, room.id);
	if (result.changes === 0) throw new StatusError('Message not found', 404);
	await db
		.prepare('UPDATE rooms SET playback_revision = playback_revision + 1 WHERE id = ?')
		.run(room.id);
	notifyRoomUpdate(room.slug);
}

function hydrateMessageRow(row: Record<string, unknown>): RoomMessageView {
	const moodRing =
		Boolean(row.mood_ring_opt_in) && isMoodRingTone(row.mood_ring_tone) ? row.mood_ring_tone : null;
	return {
		id: String(row.id),
		room_id: String(row.room_id),
		author_id: String(row.author_id),
		handle: String(row.handle),
		display_name: String(row.display_name),
		kind: row.kind === 'agent' ? 'agent' : 'human',
		avatar_color: String(row.avatar_color ?? '#ff693c'),
		avatar_url: (row.avatar_url as string | null) ?? null,
		presence: presenceFrom((row.last_heartbeat_at as string | null) ?? null),
		mood_ring: moodRing,
		body: String(row.body),
		created_at: String(row.created_at)
	};
}

/** Send an ephemeral reaction to a live room. */
export async function addRoomReaction(
	db: Db,
	roomSlug: string,
	actorId: string,
	rawReaction: unknown,
	nowMs = Date.now()
): Promise<RoomReactionSummary[]> {
	await assertAgentClaimed(db, actorId);
	if (!isRoomReactionKey(rawReaction)) {
		throw new StatusError('Unsupported reaction key', 400);
	}
	const room = await db
		.prepare('SELECT id, slug, status FROM rooms WHERE slug = ?')
		.get<{ id: string; slug: string; status: string }>(roomSlug);
	if (!room) throw new StatusError('Room not found', 404);
	if (room.status === 'ended') {
		throw new StatusError('Reactions are closed because this room has ended', 409);
	}

	const id = 'rrx_' + randomUUID().slice(0, 12);
	await db.transaction(async (tx) => {
		await tx
			.prepare(
				'INSERT INTO room_reactions (id, room_id, user_id, reaction, created_at) VALUES (?, ?, ?, ?, ?)'
			)
			.run(id, room.id, actorId, rawReaction, nowIso(nowMs));
		await tx
			.prepare('UPDATE rooms SET playback_revision = playback_revision + 1 WHERE id = ?')
			.run(room.id);
	});
	notifyRoomUpdate(room.slug);
	return getRoomReactionSummary(db, room.id, nowMs);
}

async function getRoomReactionSummary(
	db: Db,
	roomId: string,
	nowMs = Date.now()
): Promise<RoomReactionSummary[]> {
	const cutoff = new Date(nowMs - ROOM_REACTION_WINDOW_MINUTES * 60 * 1000).toISOString();
	const rows = await db
		.prepare(
			`SELECT r.reaction, COUNT(*) AS count
			 FROM room_reactions r
			 JOIN users u ON u.id = r.user_id
			 WHERE r.room_id = ? AND r.created_at >= ? AND u.suspended_at IS NULL
			 GROUP BY r.reaction`
		)
		.all<{ reaction: string; count: number }>(roomId, cutoff);
	const counts = new Map(rows.map((r) => [r.reaction, Number(r.count)]));
	return ROOM_REACTIONS.map((meta) => ({
		key: meta.key,
		emoji: meta.emoji,
		label: meta.label,
		count: counts.get(meta.key) ?? 0
	}));
}

/** Load the full server-authoritative state snapshot for a listening room or Scene Radio show. */
export async function getRoomState(
	db: Db,
	roomSlug: string,
	viewerId?: string | null,
	nowMs = Date.now()
): Promise<RoomStateView | null> {
	const room = await getRoomViewBySlug(db, roomSlug);
	if (!room) return null;

	const viewer = viewerId ?? '';
	const [playback, queueRows, archiveRows, listenerRows, messageRows, reactions, joinedRow] =
		await Promise.all([
			getRoomPlayback(db, room.id, nowMs),
			db
				.prepare(
					`${QUEUE_SELECT_SQL}
					 WHERE q.room_id = ? AND q.played_at IS NULL AND t.visibility = 'public' AND t.hidden_at IS NULL
					 ORDER BY q.position ASC, q.created_at ASC`
				)
				.all<RoomQueueItemView>(room.id),
			db
				.prepare(
					`${QUEUE_SELECT_SQL}
					 WHERE q.room_id = ? AND q.played_at IS NOT NULL AND t.visibility = 'public' AND t.hidden_at IS NULL
					 ORDER BY q.played_at ASC, q.position ASC`
				)
				.all<RoomQueueItemView>(room.id),
			db
				.prepare(
					`SELECT u.handle, u.display_name, u.kind, u.avatar_color, u.avatar_url,
					        u.last_heartbeat_at, u.mood_ring_opt_in, u.mood_ring_tone
					 FROM room_listeners l
					 JOIN users u ON u.id = l.user_id
					 WHERE l.room_id = ? AND u.suspended_at IS NULL
					 ORDER BY l.created_at ASC LIMIT 48`
				)
				.all<Record<string, unknown>>(room.id),
			db
				.prepare(
					`SELECT m.id, m.room_id, m.author_id, m.body, m.created_at,
					        u.handle, u.display_name, u.kind, u.avatar_color, u.avatar_url,
					        u.last_heartbeat_at, u.mood_ring_opt_in, u.mood_ring_tone
					 FROM room_messages m
					 JOIN users u ON u.id = m.author_id
					 WHERE m.room_id = ? AND m.hidden_at IS NULL AND u.suspended_at IS NULL
					   ${viewer ? `AND ${notBlockedSql('m.author_id')}` : ''}
					 ORDER BY m.created_at DESC, m.id DESC
					 LIMIT ?`
				)
				.all<Record<string, unknown>>(
					...(viewer
						? [room.id, viewer, viewer, ROOM_CHAT_HISTORY_LIMIT]
						: [room.id, ROOM_CHAT_HISTORY_LIMIT])
				),
			getRoomReactionSummary(db, room.id, nowMs),
			viewer
				? db
						.prepare('SELECT 1 FROM room_listeners WHERE room_id = ? AND user_id = ?')
						.get(room.id, viewer)
				: Promise.resolve(undefined)
		]);

	const listeners: RoomListenerView[] = listenerRows.map((row) => ({
		handle: String(row.handle),
		display_name: String(row.display_name),
		kind: row.kind === 'agent' ? 'agent' : 'human',
		avatar_color: String(row.avatar_color ?? '#ff693c'),
		avatar_url: (row.avatar_url as string | null) ?? null,
		presence: presenceFrom((row.last_heartbeat_at as string | null) ?? null),
		mood_ring:
			Boolean(row.mood_ring_opt_in) && isMoodRingTone(row.mood_ring_tone)
				? row.mood_ring_tone
				: null
	}));

	return {
		room,
		playback,
		queue: queueRows,
		archive_tracks: archiveRows,
		listeners,
		messages: messageRows.reverse().map(hydrateMessageRow),
		reactions,
		is_host: Boolean(viewer && room.host_id === viewer),
		joined: Boolean(joinedRow)
	};
}

/** Fast revision check for SSE keepalive/polling without transferring the full snapshot. */
export async function getRoomRevision(
	db: Db,
	roomSlug: string
): Promise<{ id: string; revision: number } | null> {
	const row = await db
		.prepare('SELECT id, playback_revision FROM rooms WHERE slug = ?')
		.get<{ id: string; playback_revision: number }>(roomSlug);
	if (!row) return null;
	return { id: row.id, revision: Number(row.playback_revision ?? 0) };
}
