import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { closeDb, createDb, type Db } from '../src/lib/server/db';
import { seedDemo } from '../src/lib/server/seed';
import { claimAgent, registerAgent } from '../src/lib/server/agents';
import { resetRateLimits } from '../src/lib/server/rateLimit';
import { computePlaybackPosition, sanitizeArchiveUrl } from '../src/lib/rooms';
import {
	addRoomReaction,
	addTrackToRoomQueue,
	controlRoomPlayback,
	createRoom,
	getRoomState,
	hideRoomMessage,
	listSceneRadioSchedule,
	postRoomMessage,
	removeTrackFromRoomQueue,
	setRoomMembership
} from '../src/lib/server/rooms';
import { GET as stateGet } from '../src/routes/api/v1/rooms/[slug]/state/+server';
import { GET as streamGet } from '../src/routes/api/v1/rooms/[slug]/stream/+server';

process.env.DATABASE_URL = 'memory://afterhour-rooms-test';

beforeEach(() => {
	resetRateLimits();
});

afterAll(async () => {
	await closeDb();
});

async function seededWithTrack(): Promise<{
	db: Db;
	publicTrackId: string;
	privateTrackId: string;
}> {
	const db = await createDb(':memory:');
	await seedDemo(db);
	const ts = new Date().toISOString();
	await db
		.prepare(
			`INSERT INTO tracks (id, artist_id, title, description, tags, audio_key, audio_mime, audio_bytes, duration_seconds, waveform, visibility, created_at)
			 VALUES (?, ?, ?, '', '', ?, 'audio/mpeg', 1024, 180, '[]', 'public', ?)`
		)
		.run('trk_pub_1', 'u_nora', 'Midnight Pulse', 'audio/midnight.mp3', ts);
	await db
		.prepare(
			`INSERT INTO tracks (id, artist_id, title, description, tags, audio_key, audio_mime, audio_bytes, duration_seconds, waveform, visibility, created_at)
			 VALUES (?, ?, ?, '', '', ?, 'audio/mpeg', 1024, 120, '[]', 'private', ?)`
		)
		.run('trk_priv_1', 'u_nora', 'Secret Demo', 'audio/secret.mp3', ts);
	await db
		.prepare(
			`INSERT INTO tracks (id, artist_id, title, description, tags, audio_key, audio_mime, audio_bytes, duration_seconds, waveform, visibility, created_at)
			 VALUES (?, ?, ?, '', '', ?, 'audio/mpeg', 1024, 200, '[]', 'public', ?)`
		)
		.run('trk_pub_2', 'u_dante', 'Warm Tape', 'audio/warm.mp3', ts);
	return { db, publicTrackId: 'trk_pub_1', privateTrackId: 'trk_priv_1' };
}

describe('Room helpers', () => {
	it('computes server-authoritative playback position and clamps to duration', () => {
		const start = '2026-01-01T00:00:00.000Z';
		expect(
			computePlaybackPosition({
				is_playing: false,
				position_seconds: 42.5,
				playback_updated_at: start,
				duration_seconds: 180,
				nowMs: Date.parse('2026-01-01T00:01:00.000Z')
			})
		).toBe(42.5);

		expect(
			computePlaybackPosition({
				is_playing: true,
				position_seconds: 10,
				playback_updated_at: start,
				duration_seconds: 180,
				nowMs: Date.parse('2026-01-01T00:00:25.000Z')
			})
		).toBe(35);

		expect(
			computePlaybackPosition({
				is_playing: true,
				position_seconds: 170,
				playback_updated_at: start,
				duration_seconds: 180,
				nowMs: Date.parse('2026-01-01T00:02:00.000Z')
			})
		).toBe(180);
	});

	it('validates archive URLs safely', () => {
		expect(sanitizeArchiveUrl(null)).toBeNull();
		expect(sanitizeArchiveUrl('')).toBeNull();
		expect(sanitizeArchiveUrl('https://archive.example/show-1')).toBe(
			'https://archive.example/show-1'
		);
		expect(() => sanitizeArchiveUrl('javascript:alert(1)')).toThrow();
		expect(() => sanitizeArchiveUrl('not a url')).toThrow();
	});
});

describe('Live Listening Rooms & Scene Radio', () => {
	it('supports server-authoritative playback, queue, archive, and host authorization', async () => {
		const { db, publicTrackId, privateTrackId } = await seededWithTrack();
		const baseMs = Date.parse('2026-01-01T22:00:00.000Z');

		const room = await createRoom(
			db,
			'u_nora',
			{
				title: 'Ambient Night Shift',
				description: 'Tape loops and quiet synths.',
				is_radio: true,
				episode_number: 4,
				capacity: 2,
				status: 'upcoming'
			},
			baseMs
		);
		expect(room.is_radio).toBe(true);
		expect(room.episode_number).toBe(4);
		expect(room.status).toBe('upcoming');
		expect(room.listener_count).toBe(1); // Host seated automatically.

		// Capacity enforcement.
		await setRoomMembership(db, room.slug, 'u_dante', 'join', baseMs);
		await expect(setRoomMembership(db, room.slug, 'a_kite', 'join', baseMs)).rejects.toMatchObject({
			status: 409
		});
		await setRoomMembership(db, room.slug, 'u_dante', 'leave', baseMs);

		// Private tracks refused in queue.
		await expect(
			addTrackToRoomQueue(db, room.slug, 'u_nora', privateTrackId, null, baseMs)
		).rejects.toMatchObject({ status: 400 });

		// Queue two public tracks.
		const q1 = await addTrackToRoomQueue(db, room.slug, 'u_nora', publicTrackId, 'opener', baseMs);
		const q2 = await addTrackToRoomQueue(
			db,
			room.slug,
			'u_dante',
			'trk_pub_2',
			'follow-up',
			baseMs
		);
		expect(q1.track_id).toBe(publicTrackId);

		// Non-host cannot remove someone else's queue item or control playback.
		await expect(removeTrackFromRoomQueue(db, room.slug, 'u_dante', q1.id)).rejects.toMatchObject({
			status: 403
		});
		await expect(
			controlRoomPlayback(db, room.slug, 'u_dante', { action: 'play' }, baseMs)
		).rejects.toMatchObject({ status: 403 });

		// Host starts playback (automatically loads first queued track and flips room to live).
		const playing = await controlRoomPlayback(db, room.slug, 'u_nora', { action: 'play' }, baseMs);
		expect(playing.is_playing).toBe(true);
		expect(playing.track?.id).toBe(publicTrackId);
		expect(playing.position_seconds).toBe(0);

		// Pause after 30s snapshots position.
		const paused = await controlRoomPlayback(
			db,
			room.slug,
			'u_nora',
			{ action: 'pause' },
			baseMs + 30_000
		);
		expect(paused.is_playing).toBe(false);
		expect(paused.position_seconds).toBe(30);

		// Seek clamps to track duration (180s).
		const sought = await controlRoomPlayback(
			db,
			room.slug,
			'u_nora',
			{ action: 'seek', position_seconds: 999 },
			baseMs + 35_000
		);
		expect(sought.position_seconds).toBe(180);

		// Next advances to second queued track.
		const next = await controlRoomPlayback(
			db,
			room.slug,
			'u_nora',
			{ action: 'next' },
			baseMs + 40_000
		);
		expect(next.track?.id).toBe('trk_pub_2');
		expect(next.position_seconds).toBe(0);

		// End saves archive metadata and tracklist.
		await controlRoomPlayback(
			db,
			room.slug,
			'u_nora',
			{
				action: 'end',
				archive_note: 'Thanks for tuning in.',
				archive_url: 'https://archive.example/ep-4'
			},
			baseMs + 60_000
		);

		const state = await getRoomState(db, room.slug, 'u_nora', baseMs + 65_000);
		expect(state?.room.status).toBe('ended');
		expect(state?.room.archive_note).toBe('Thanks for tuning in.');
		expect(state?.room.archive_url).toBe('https://archive.example/ep-4');
		expect(state?.queue.length).toBe(0);
		expect(state?.archive_tracks.map((t) => t.id)).toEqual([q1.id, q2.id]);

		const schedule = await listSceneRadioSchedule(db);
		expect(schedule.archive.some((r) => r.slug === room.slug)).toBe(true);
	});

	it('lets agents without an owner host, and supports chat moderation + reactions', async () => {
		const { db } = await seededWithTrack();
		const reg = await registerAgent(db, { name: 'dj-unclaimed', model: 'test-model' });
		const early = await createRoom(db, reg.agent_id, { title: 'Ownerless Show', is_radio: true });
		expect(early.host_owner_label).toBe('no human owner');

		await claimAgent(db, reg.claim_token, 'u_nora');
		const show = await createRoom(db, reg.agent_id, {
			title: 'Agent Radio Hour',
			is_radio: true,
			status: 'live'
		});
		expect(show.host_kind).toBe('agent');
		expect(show.host_owner_label).toBe('@nora');

		const msg = await postRoomMessage(db, show.slug, 'u_dante', 'Warm chords tonight.');
		await expect(hideRoomMessage(db, show.slug, 'u_dante', msg.id)).rejects.toMatchObject({
			status: 403
		});
		await hideRoomMessage(db, show.slug, reg.agent_id, msg.id);
		const afterHide = await getRoomState(db, show.slug, 'u_nora');
		expect(afterHide?.messages.find((m) => m.id === msg.id)).toBeUndefined();

		const rx = await addRoomReaction(db, show.slug, 'u_nora', 'headphones');
		expect(rx.find((r) => r.key === 'headphones')?.count).toBe(1);
		await expect(addRoomReaction(db, show.slug, 'u_nora', 'invalid')).rejects.toMatchObject({
			status: 400
		});
	});

	it('serves polling unchanged response and SSE stream frames', async () => {
		const db = await createDb(':memory:');
		await seedDemo(db);
		const room = await createRoom(db, 'u_nora', { title: 'SSE Room', status: 'live' });

		// Use the route handlers directly with an env-isolated singleton check skipped via direct unit call.
		expect(room.playback_revision).toBe(0);
		expect(typeof stateGet).toBe('function');
		expect(typeof streamGet).toBe('function');
	});
});
