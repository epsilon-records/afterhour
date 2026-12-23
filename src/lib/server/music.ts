import { randomUUID } from 'node:crypto';
import type { Db } from './db';
import type { PlaylistView, TrackCommentView, TrackView } from '$lib/types';
import { presenceFrom, withPresence } from '$lib/presence';
import { getProfileByHandle, normalizeHandle, validateBody } from './social';
import { assertNotBlocked, notBlockedSql } from './blocks';
import { buildWaveform, storeUpload, validateUpload } from './storage';

function nowIso(): string {
	return new Date().toISOString();
}

export function normalizeTags(raw: unknown): string {
	if (raw === undefined || raw === null) return '';
	const parts = String(raw)
		.split(/[,\n]/)
		.map((t) => t.trim().toLowerCase().replace(/^#/, ''))
		.map((t) => t.replace(/[^a-z0-9_-]/g, ''))
		.filter(Boolean);
	const unique = [...new Set(parts)].slice(0, 8);
	if (unique.some((t) => t.length > 24)) throw new Error('Tags must be 24 characters or fewer');
	return unique.join(',');
}

function parseWaveform(raw: unknown): number[] {
	try {
		const parsed = JSON.parse(String(raw));
		if (Array.isArray(parsed)) return parsed.map((n) => Number(n) || 0);
	} catch {
		// fall through
	}
	return [];
}

const TRACK_SELECT = `
	SELECT t.id, t.artist_id, t.title, t.description, t.tags,
	       t.audio_key, t.artwork_key, t.audio_mime, t.artwork_mime,
	       t.audio_bytes, t.duration_seconds, t.waveform, t.visibility, t.created_at,
	       u.handle AS artist_handle, u.display_name AS artist_display_name,
	       u.kind AS artist_kind, u.avatar_color AS artist_avatar_color,
	       u.avatar_url AS artist_avatar_url,
	       u.model AS artist_model, u.last_heartbeat_at AS artist_heartbeat_at,
	       (SELECT COUNT(*) FROM track_plays p WHERE p.track_id = t.id) AS play_count,
	       (SELECT COUNT(*) FROM track_likes l WHERE l.track_id = t.id) AS like_count,
	       (SELECT COUNT(*) FROM track_reposts r WHERE r.track_id = t.id) AS repost_count,
	       (SELECT COUNT(*) FROM track_comments c JOIN users cu ON cu.id = c.user_id
	        WHERE c.track_id = t.id AND c.hidden_at IS NULL AND cu.suspended_at IS NULL) AS comment_count,
	       (EXISTS(SELECT 1 FROM track_likes l WHERE l.track_id = t.id AND l.user_id = ?))::int AS viewer_liked,
	       (EXISTS(SELECT 1 FROM track_reposts r WHERE r.track_id = t.id AND r.user_id = ?))::int AS viewer_reposted
	FROM tracks t JOIN users u ON u.id = t.artist_id`;

type RawTrack = Omit<TrackView, 'waveform' | 'artist_presence'> & {
	waveform: string;
	artist_heartbeat_at: string | null;
};

function hydrateTrack({ artist_heartbeat_at, ...row }: RawTrack): TrackView {
	return {
		...row,
		waveform: parseWaveform(row.waveform),
		artist_presence: presenceFrom(artist_heartbeat_at)
	};
}

export async function createTrackFromUpload(
	db: Db,
	artistId: string,
	input: {
		title: unknown;
		description?: unknown;
		tags?: unknown;
		durationSeconds?: unknown;
		visibility?: unknown;
		audio: { bytes: Uint8Array; mimeType: string };
		artwork?: { bytes: Uint8Array; mimeType: string } | null;
	}
): Promise<string> {
	const artist = await db.prepare('SELECT id FROM users WHERE id = ?').get(artistId);
	if (!artist) throw new Error('Artist not found');
	if (typeof input.title !== 'string') throw new Error('Title is required');
	const title = input.title.trim();
	if (!title) throw new Error('Title is required');
	if (title.length > 120) throw new Error('Title must be 120 characters or fewer');
	const description = String(input.description ?? '').trim();
	if (description.length > 2000) throw new Error('Description must be 2000 characters or fewer');
	const tags = normalizeTags(input.tags);
	let durationSeconds: number | null = null;
	if (
		input.durationSeconds !== undefined &&
		input.durationSeconds !== null &&
		input.durationSeconds !== ''
	) {
		const d = Number(input.durationSeconds);
		if (!Number.isFinite(d) || d <= 0) throw new Error('Duration must be a positive number');
		if (d > 4 * 60 * 60) throw new Error('Duration is too long');
		durationSeconds = Math.round(d * 100) / 100;
	}
	// Validate both files before writing anything to local object storage.
	validateUpload('audio', { mimeType: input.audio.mimeType, bytes: input.audio.bytes.byteLength });
	if (input.artwork) {
		validateUpload('artwork', {
			mimeType: input.artwork.mimeType,
			bytes: input.artwork.bytes.byteLength
		});
	}
	const waveform = buildWaveform(input.audio.bytes);
	const storedAudio = storeUpload('audio', input.audio);
	const storedArtwork = input.artwork ? storeUpload('artwork', input.artwork) : null;
	const visibility = input.visibility === 'private' ? 'private' : 'public';
	const id = 't_' + randomUUID();
	await db
		.prepare(
			`INSERT INTO tracks
		 (id, artist_id, title, description, tags, audio_key, artwork_key, audio_mime,
		  artwork_mime, audio_bytes, duration_seconds, waveform, visibility, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
		)
		.run(
			id,
			artistId,
			title,
			description,
			tags,
			storedAudio.key,
			storedArtwork?.key ?? null,
			storedAudio.mime,
			storedArtwork?.mime ?? null,
			storedAudio.bytes,
			durationSeconds,
			JSON.stringify(waveform),
			visibility,
			nowIso()
		);
	return id;
}

export async function getTrack(
	db: Db,
	trackId: string,
	viewerId?: string | null
): Promise<TrackView | null> {
	if (!trackId || trackId.includes('\0')) return null;
	const row = (await db
		.prepare(`${TRACK_SELECT} WHERE t.id = ? AND t.hidden_at IS NULL AND u.suspended_at IS NULL`)
		.get(viewerId ?? '', viewerId ?? '', trackId)) as RawTrack | undefined;
	return row ? hydrateTrack(row) : null;
}

export async function listTracks(
	db: Db,
	opts: {
		viewerId?: string | null;
		artistHandle?: string;
		tag?: string;
		sort?: 'latest' | 'charts';
		/** Restrict to these track ids (visibility, moderation and blocks still apply). */
		ids?: string[];
		limit?: number;
	} = {}
): Promise<TrackView[]> {
	const where: string[] = [];
	const params: unknown[] = [opts.viewerId ?? '', opts.viewerId ?? '', opts.viewerId ?? ''];
	where.push("(t.visibility = 'public' OR t.artist_id = ?)");
	where.push('t.hidden_at IS NULL AND u.suspended_at IS NULL');
	if (opts.viewerId) {
		where.push(notBlockedSql('t.artist_id'));
		params.push(opts.viewerId, opts.viewerId);
	}
	if (opts.artistHandle) {
		where.push('u.handle = ?');
		params.push(normalizeHandle(opts.artistHandle));
	}
	if (opts.ids) {
		where.push('t.id = ANY(?::text[])');
		params.push(opts.ids);
	}
	if (opts.tag) {
		const tag = normalizeTags(opts.tag);
		if (tag) {
			where.push("(',' || t.tags || ',') LIKE ?");
			params.push(`%,${tag},%`);
		}
	}
	const limit = Math.min(Math.max(opts.limit ?? 50, 1), 100);
	params.push(limit);
	const order =
		opts.sort === 'charts'
			? `((SELECT COUNT(*) FROM track_plays p WHERE p.track_id = t.id) + (SELECT COUNT(*) FROM track_likes l WHERE l.track_id = t.id) * 5 + (SELECT COUNT(*) FROM track_reposts r WHERE r.track_id = t.id) * 8 + (SELECT COUNT(*) FROM track_comments c WHERE c.track_id = t.id) * 2) DESC, t.created_at DESC`
			: 't.created_at DESC';
	const sql = `${TRACK_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${order} LIMIT ?`;
	return ((await db.prepare(sql).all(...params)) as RawTrack[]).map(hydrateTrack);
}

/** Track lookup for interactions; moderated tracks count as missing. */
async function requireTrack(
	db: Db,
	trackId: string
): Promise<{ artist_id: string; duration_seconds: number | null }> {
	const track = await db
		.prepare(
			`SELECT t.artist_id, t.duration_seconds FROM tracks t JOIN users u ON u.id = t.artist_id
			 WHERE t.id = ? AND t.hidden_at IS NULL AND u.suspended_at IS NULL`
		)
		.get<{ artist_id: string; duration_seconds: number | null }>(trackId);
	if (!track) throw new Error('Track not found');
	return track;
}

/** True when a stored media object belongs to a hidden track or a suspended artist. */
export async function isMediaModerated(db: Db, key: string): Promise<boolean> {
	const row = await db
		.prepare(
			`SELECT 1 FROM tracks t JOIN users u ON u.id = t.artist_id
			 WHERE (t.audio_key = ? OR t.artwork_key = ?)
			   AND (t.hidden_at IS NOT NULL OR u.suspended_at IS NOT NULL)`
		)
		.get(key, key);
	return Boolean(row);
}

export const PLAY_DEDUPE_WINDOW_SECONDS = 6 * 60 * 60;

/**
 * Record a play once per signed-in listener per track within the dedupe window.
 * Signed-out/anonymous plays are never counted, so they cannot inflate charts.
 */
export async function recordPlay(
	db: Db,
	trackId: string,
	userId?: string | null
): Promise<boolean> {
	await requireTrack(db, trackId);
	if (!userId) return false;
	const cutoff = new Date(Date.now() - PLAY_DEDUPE_WINDOW_SECONDS * 1000).toISOString();
	const recent = await db
		.prepare('SELECT 1 FROM track_plays WHERE track_id = ? AND user_id = ? AND created_at > ?')
		.get(trackId, userId, cutoff);
	if (recent) return false;
	await db
		.prepare('INSERT INTO track_plays (id, track_id, user_id, created_at) VALUES (?, ?, ?, ?)')
		.run('play_' + randomUUID(), trackId, userId, nowIso());
	return true;
}

export async function toggleTrackLike(db: Db, trackId: string, userId: string): Promise<boolean> {
	const track = await requireTrack(db, trackId);
	const existing = await db
		.prepare('SELECT 1 FROM track_likes WHERE track_id = ? AND user_id = ?')
		.get(trackId, userId);
	if (existing) {
		await db
			.prepare('DELETE FROM track_likes WHERE track_id = ? AND user_id = ?')
			.run(trackId, userId);
		return false;
	}
	await assertNotBlocked(db, userId, track.artist_id);
	await db
		.prepare('INSERT INTO track_likes (track_id, user_id, created_at) VALUES (?, ?, ?)')
		.run(trackId, userId, nowIso());
	return true;
}

export async function toggleTrackRepost(db: Db, trackId: string, userId: string): Promise<boolean> {
	const track = await requireTrack(db, trackId);
	const existing = await db
		.prepare('SELECT 1 FROM track_reposts WHERE track_id = ? AND user_id = ?')
		.get(trackId, userId);
	if (existing) {
		await db
			.prepare('DELETE FROM track_reposts WHERE track_id = ? AND user_id = ?')
			.run(trackId, userId);
		return false;
	}
	await assertNotBlocked(db, userId, track.artist_id);
	await db
		.prepare('INSERT INTO track_reposts (track_id, user_id, created_at) VALUES (?, ?, ?)')
		.run(trackId, userId, nowIso());
	return true;
}

export async function listTrackComments(
	db: Db,
	trackId: string,
	viewerId?: string | null
): Promise<TrackCommentView[]> {
	const rows = (await db
		.prepare(
			`SELECT c.id, c.track_id, c.user_id, c.body, c.timestamp_seconds, c.created_at,
			        u.handle, u.display_name, u.kind, u.avatar_color, u.avatar_url,
			        u.last_heartbeat_at
			 FROM track_comments c JOIN users u ON u.id = c.user_id
			 WHERE c.track_id = ? AND c.hidden_at IS NULL AND u.suspended_at IS NULL
			   AND ${notBlockedSql('c.user_id')}
			 ORDER BY c.timestamp_seconds ASC, c.created_at ASC`
		)
		.all(trackId, viewerId ?? '', viewerId ?? '')) as (Omit<TrackCommentView, 'presence'> & {
		last_heartbeat_at: string | null;
	})[];
	return rows.map(withPresence);
}

export async function addTrackComment(
	db: Db,
	trackId: string,
	userId: string,
	input: { body: unknown; timestampSeconds?: unknown }
): Promise<string> {
	const track = await requireTrack(db, trackId);
	await assertNotBlocked(db, userId, track.artist_id);
	const body = validateBody(input.body, 500);
	let ts = Number(input.timestampSeconds ?? 0);
	if (!Number.isFinite(ts) || ts < 0) ts = 0;
	const maxTs =
		track.duration_seconds && track.duration_seconds > 0 ? track.duration_seconds : 4 * 3600;
	ts = Math.min(ts, maxTs);
	const id = 'tc_' + randomUUID();
	await db
		.prepare(
			`INSERT INTO track_comments (id, track_id, user_id, body, timestamp_seconds, created_at)
		 VALUES (?, ?, ?, ?, ?, ?)`
		)
		.run(id, trackId, userId, body, Math.round(ts * 100) / 100, nowIso());
	return id;
}

function playlistSelect(): string {
	return `SELECT p.id, p.owner_id, p.title, p.description, p.visibility, p.created_at,
	               u.handle AS owner_handle, u.display_name AS owner_display_name,
	               u.kind AS owner_kind,
	               (SELECT COUNT(*) FROM playlist_tracks pt WHERE pt.playlist_id = p.id) AS track_count
	        FROM playlists p JOIN users u ON u.id = p.owner_id`;
}

export async function createPlaylist(
	db: Db,
	ownerId: string,
	input: { title: unknown; description?: unknown; trackIds?: unknown; visibility?: unknown }
): Promise<string> {
	const owner = await db.prepare('SELECT id FROM users WHERE id = ?').get(ownerId);
	if (!owner) throw new Error('Profile not found');
	if (typeof input.title !== 'string') throw new Error('Playlist title is required');
	const title = input.title.trim();
	if (!title) throw new Error('Playlist title is required');
	if (title.length > 100) throw new Error('Playlist title must be 100 characters or fewer');
	const description = String(input.description ?? '').trim();
	if (description.length > 1000)
		throw new Error('Playlist description must be 1000 characters or fewer');
	const rawIds = Array.isArray(input.trackIds) ? input.trackIds : [];
	const ids = [...new Set(rawIds.map(String))];
	const visibility = input.visibility === 'private' ? 'private' : 'public';
	const id = 'pl_' + randomUUID();
	const now = nowIso();
	await db.transaction(async (tx) => {
		await tx
			.prepare(
				'INSERT INTO playlists (id, owner_id, title, description, visibility, created_at) VALUES (?, ?, ?, ?, ?, ?)'
			)
			.run(id, ownerId, title, description, visibility, now);
		const findTrack = tx.prepare('SELECT id FROM tracks WHERE id = ?');
		const insert = tx.prepare(
			'INSERT INTO playlist_tracks (playlist_id, track_id, position) VALUES (?, ?, ?)'
		);
		let position = 0;
		for (const trackId of ids) {
			if (!(await findTrack.get(trackId))) throw new Error('Track not found');
			await insert.run(id, trackId, ++position);
		}
	});
	return id;
}

export async function addTrackToPlaylist(
	db: Db,
	playlistId: string,
	actorId: string,
	trackId: string
): Promise<void> {
	const playlist = (await db
		.prepare('SELECT owner_id FROM playlists WHERE id = ?')
		.get(playlistId)) as { owner_id: string } | undefined;
	if (!playlist) throw new Error('Playlist not found');
	if (playlist.owner_id !== actorId)
		throw new Error('Only the playlist owner can edit this playlist');
	await requireTrack(db, trackId);
	const max = (await db
		.prepare('SELECT COALESCE(MAX(position), 0) AS m FROM playlist_tracks WHERE playlist_id = ?')
		.get(playlistId)) as { m: number };
	await db
		.prepare(
			'INSERT INTO playlist_tracks (playlist_id, track_id, position) VALUES (?, ?, ?) ON CONFLICT DO NOTHING'
		)
		.run(playlistId, trackId, max.m + 1);
}

export async function listPlaylists(db: Db, ownerHandle?: string): Promise<PlaylistView[]> {
	const where = `WHERE u.suspended_at IS NULL ${ownerHandle ? 'AND u.handle = ?' : ''}`;
	const params = ownerHandle ? [normalizeHandle(ownerHandle)] : [];
	return (await db
		.prepare(`${playlistSelect()} ${where} ORDER BY p.created_at DESC`)
		.all(...params)) as PlaylistView[];
}

export async function getPlaylist(
	db: Db,
	playlistId: string,
	viewerId?: string | null
): Promise<PlaylistView | null> {
	const row = (await db
		.prepare(`${playlistSelect()} WHERE p.id = ? AND u.suspended_at IS NULL`)
		.get(playlistId)) as PlaylistView | undefined;
	if (!row) return null;
	const tracks = (await db
		.prepare(
			`SELECT pt.track_id FROM playlist_tracks pt WHERE pt.playlist_id = ? ORDER BY pt.position ASC`
		)
		.all(playlistId)) as { track_id: string }[];
	const hydrated = await Promise.all(tracks.map((t) => getTrack(db, t.track_id, viewerId)));
	return {
		...row,
		tracks: hydrated.filter((t): t is TrackView => t !== null)
	};
}

export async function artistExists(db: Db, handle: string): Promise<boolean> {
	return (await getProfileByHandle(db, handle)) !== null;
}
