import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDb, createDb, type Db } from '../src/lib/server/db';
import { seedDemo } from '../src/lib/server/seed';
import {
	addTrackComment,
	addTrackToPlaylist,
	createPlaylist,
	createTrackFromUpload,
	getPlaylist,
	getTrack,
	listPlaylists,
	listTrackComments,
	listTracks,
	normalizeTags,
	recordPlay,
	toggleTrackLike,
	toggleTrackRepost
} from '../src/lib/server/music';
import {
	MAX_AUDIO_BYTES,
	isValidMediaKey,
	buildWaveform,
	statStoredObject,
	validateUpload
} from '../src/lib/server/storage';
import { formatTime, progressRatio, seekTimeFromRatio } from '../src/lib/player';
import { GET as mediaGet } from '../src/routes/media/[...key]/+server';

let tmpDir: string;
let db: Db;

function fakeWav(len = 2048): Uint8Array {
	const bytes = new Uint8Array(len);
	for (let i = 0; i < len; i++) bytes[i] = 128 + Math.round(Math.sin(i / 13) * 80);
	return bytes;
}

beforeAll(async () => {
	tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afterhour-music-'));
	process.env.AFTERHOUR_STORAGE_DIR = tmpDir;
	db = await createDb(':memory:');
	await seedDemo(db);
});

afterAll(async () => {
	await closeDb();
	await db.close();
	fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('track upload validation and local object storage', () => {
	it('seeds tracks with playable media keys', async () => {
		const tracks = await listTracks(db);
		expect(tracks.length).toBeGreaterThan(0);
		for (const track of tracks) expect(isValidMediaKey(track.audio_key)).toBe(true);
	});

	it('validates mime, size and tags', async () => {
		expect(validateUpload('audio', { mimeType: 'audio/wav', bytes: 100 })).toEqual({
			mime: 'audio/wav',
			ext: 'wav'
		});
		expect(() => validateUpload('audio', { mimeType: 'text/plain', bytes: 100 })).toThrow(
			/Unsupported/
		);
		expect(() => validateUpload('audio', { mimeType: 'audio/wav', bytes: 0 })).toThrow(/empty/);
		expect(() =>
			validateUpload('audio', { mimeType: 'audio/wav', bytes: MAX_AUDIO_BYTES + 1 })
		).toThrow(/15 MB/);
		expect(() => validateUpload('artwork', { mimeType: 'image/png', bytes: 10 })).not.toThrow();
		expect(normalizeTags('Ambient, #Synth, ambient, lofi!')).toBe('ambient,synth,lofi');
		expect(() => normalizeTags('a'.repeat(25))).toThrow(/24/);
	});

	it('builds deterministic waveform bars in 10..100', async () => {
		const bytes = fakeWav(4096);
		const wf = buildWaveform(bytes, 48);
		expect(wf).toHaveLength(48);
		expect(wf).toEqual(buildWaveform(bytes, 48));
		expect(wf.every((n) => n >= 10 && n <= 100)).toBe(true);
		expect(buildWaveform(new Uint8Array(0), 16)).toHaveLength(16);
	});

	it('stores uploaded audio/artwork locally and creates a playable track', async () => {
		const id = await createTrackFromUpload(db, 'u_nora', {
			title: '  Test Track  ',
			description: 'A test upload',
			tags: 'test, ambient, test',
			durationSeconds: '12.345',
			audio: { bytes: fakeWav(4096), mimeType: 'audio/wav' },
			artwork: { bytes: new Uint8Array([1, 2, 3, 4]), mimeType: 'image/png' }
		});
		const track = (await getTrack(db, id, 'u_nora'))!;
		expect(track.title).toBe('Test Track');
		expect(track.artist_handle).toBe('nora');
		expect(track.tags).toBe('test,ambient');
		expect(track.duration_seconds).toBe(12.35);
		expect(track.audio_bytes).toBe(4096);
		expect(track.waveform).toHaveLength(64);
		expect(track.audio_key).toMatch(/^audio\/[a-f0-9-]+\.wav$/);
		expect(track.artwork_key).toMatch(/^artwork\/[a-f0-9-]+\.png$/);
		expect((await statStoredObject(track.audio_key))?.size).toBe(4096);
		expect((await statStoredObject(track.artwork_key!))?.mime).toBe('image/png');
		await expect(statStoredObject('../etc/passwd')).rejects.toThrow(/Invalid media key/);
	});

	it('serves uploaded media with HTTP byte-range support for seeking/playback', async () => {
		// The media route checks the app database for moderated tracks.
		process.env.DATABASE_URL = 'memory://afterhour-music-test';
		const track = (await listTracks(db, { artistHandle: 'nora' })).find(
			(t) => t.title === 'Test Track'
		)!;
		const event = (key: string, range?: string) =>
			({
				params: { key },
				request: new Request(`http://localhost/media/${key}`, {
					headers: range ? { range } : undefined
				})
			}) as any;
		const full = await mediaGet(event(track.audio_key));
		expect(full.status).toBe(200);
		expect(full.headers.get('content-type')).toBe('audio/wav');
		expect(full.headers.get('accept-ranges')).toBe('bytes');
		expect((await full.arrayBuffer()).byteLength).toBe(4096);

		const partial = await mediaGet(event(track.audio_key, 'bytes=100-199'));
		expect(partial.status).toBe(206);
		expect(partial.headers.get('content-range')).toBe('bytes 100-199/4096');
		expect(partial.headers.get('content-length')).toBe('100');
		expect((await partial.arrayBuffer()).byteLength).toBe(100);

		const openEnd = await mediaGet(event(track.audio_key, 'bytes=4000-'));
		expect(openEnd.status).toBe(206);
		expect((await openEnd.arrayBuffer()).byteLength).toBe(96);

		const suffix = await mediaGet(event(track.audio_key, 'bytes=-500'));
		expect(suffix.status).toBe(206);
		expect(suffix.headers.get('content-range')).toBe('bytes 3596-4095/4096');
		expect((await suffix.arrayBuffer()).byteLength).toBe(500);

		const badRange = await mediaGet(event(track.audio_key, 'bytes=9999-'));
		expect(badRange.status).toBe(416);
		expect(await mediaGet(event('audio/missing.wav'))).toHaveProperty('status', 404);
		expect(await mediaGet(event('../etc/passwd'))).toHaveProperty('status', 404);
		const art = await mediaGet(event(track.artwork_key!));
		expect(art.status).toBe(200);
		expect(art.headers.get('content-type')).toBe('image/png');
	});

	it('rejects invalid uploads and account boundaries', async () => {
		await expect(
			createTrackFromUpload(db, 'u_nora', {
				title: 'Bad mime',
				audio: { bytes: fakeWav(), mimeType: 'application/octet-stream' }
			})
		).rejects.toThrow(/Unsupported audio/);
		await expect(
			createTrackFromUpload(db, 'u_nora', {
				title: 'Empty',
				audio: { bytes: new Uint8Array(0), mimeType: 'audio/wav' }
			})
		).rejects.toThrow(/empty/);
		await expect(
			createTrackFromUpload(db, 'u_nora', {
				title: '',
				audio: { bytes: fakeWav(), mimeType: 'audio/wav' }
			})
		).rejects.toThrow(/Title/);
		await expect(
			createTrackFromUpload(db, 'u_nora', {
				title: 'x'.repeat(121),
				audio: { bytes: fakeWav(), mimeType: 'audio/wav' }
			})
		).rejects.toThrow(/120/);
		await expect(
			createTrackFromUpload(db, 'ghost', {
				title: 'No artist',
				audio: { bytes: fakeWav(), mimeType: 'audio/wav' }
			})
		).rejects.toThrow(/Artist not found/);
		// validate artwork before writing audio: no orphans
		await expect(
			createTrackFromUpload(db, 'u_nora', {
				title: 'Bad artwork',
				audio: { bytes: fakeWav(), mimeType: 'audio/wav' },
				artwork: { bytes: new Uint8Array([1]), mimeType: 'text/plain' }
			})
		).rejects.toThrow(/Unsupported artwork/);
	});
});

describe('playback helpers, likes, reposts, timed comments and charts', () => {
	it('computes seek ratios and time formatting for interactive playback', async () => {
		expect(progressRatio(30, 120)).toBe(0.25);
		expect(progressRatio(10, 0)).toBe(0);
		expect(seekTimeFromRatio(0.5, 120)).toBe(60);
		expect(seekTimeFromRatio(2, 120)).toBe(120);
		expect(seekTimeFromRatio(-1, 120)).toBe(0);
		expect(formatTime(0)).toBe('0:00');
		expect(formatTime(65.9)).toBe('1:05');
	});

	it('supports likes, reposts, plays, timed comments and discovery sorts', async () => {
		const trackId = (await listTracks(db, { artistHandle: 'nora' }))[0].id;
		const before = (await getTrack(db, trackId))!;
		expect(await toggleTrackLike(db, trackId, 'u_lena')).toBe(true);
		expect(await toggleTrackRepost(db, trackId, 'u_lena')).toBe(true);
		await recordPlay(db, trackId, 'u_lena');
		const commentId = await addTrackComment(db, trackId, 'u_lena', {
			body: 'Right here.',
			timestampSeconds: '1.25'
		});
		expect(addTrackComment).toBeTypeOf('function');
		const comments = await listTrackComments(db, trackId);
		expect(comments.find((c) => c.id === commentId)?.timestamp_seconds).toBe(1.25);
		const after = (await getTrack(db, trackId, 'u_lena'))!;
		expect(after.like_count).toBe(before.like_count + 1);
		expect(after.repost_count).toBe(before.repost_count + 1);
		expect(after.play_count).toBe(before.play_count + 1);
		expect(after.viewer_liked).toBe(1);
		expect(after.viewer_reposted).toBe(1);
		// toggle off
		expect(await toggleTrackLike(db, trackId, 'u_lena')).toBe(false);
		expect(await toggleTrackRepost(db, trackId, 'u_lena')).toBe(false);

		// timed comment clamps to track duration
		const clamped = await addTrackComment(db, trackId, 'u_lena', {
			body: 'Past the end',
			timestampSeconds: 9999
		});
		expect(
			(await listTrackComments(db, trackId)).find((c) => c.id === clamped)?.timestamp_seconds
		).toBeLessThanOrEqual(before.duration_seconds!);
		await expect(addTrackComment(db, trackId, 'u_lena', { body: '   ' })).rejects.toThrow(/empty/);
		await expect(addTrackComment(db, 'missing', 'u_lena', { body: 'hi' })).rejects.toThrow(
			/not found/
		);

		const latest = await listTracks(db, { sort: 'latest' });
		expect(latest.length).toBeGreaterThanOrEqual(4);
		const charts = await listTracks(db, { sort: 'charts' });
		expect(charts.length).toBe(latest.length);
		expect((await listTracks(db, { tag: 'ambient' })).length).toBeGreaterThan(0);
		expect(
			(await listTracks(db, { tag: 'ambient' })).every((t) => t.tags.includes('ambient'))
		).toBe(true);
	});
});

describe('playlists and sets', () => {
	it('creates ordered playlists and enforces owner-only editing', async () => {
		const tracks = await listTracks(db);
		const first = tracks.find((t) => t.id === 't_low_signal')!;
		const second = tracks.find((t) => t.id === 't_paper_moon')!;
		const id = await createPlaylist(db, 'u_nora', {
			title: '  Test Set  ',
			description: 'Ordered tracks',
			trackIds: [second.id, first.id, second.id]
		});
		const playlist = (await getPlaylist(db, id, 'u_nora'))!;
		expect(playlist.title).toBe('Test Set');
		expect(playlist.track_count).toBe(2);
		expect(playlist.tracks?.map((t) => t.id)).toEqual([second.id, first.id]);
		expect((await listPlaylists(db, 'nora')).map((p) => p.id)).toContain(id);

		// only playlist owner can add tracks
		await expect(addTrackToPlaylist(db, id, 'u_lena', 't_tape_rain')).rejects.toThrow(/owner/);
		await addTrackToPlaylist(db, id, 'u_nora', 't_tape_rain');
		await addTrackToPlaylist(db, id, 'u_nora', 't_tape_rain');
		const updated = (await getPlaylist(db, id))!;
		expect(updated.track_count).toBe(3);
		expect(updated.tracks?.at(-1)?.id).toBe('t_tape_rain');

		await expect(createPlaylist(db, 'u_nora', { title: '' })).rejects.toThrow(/title/);
		await expect(
			createPlaylist(db, 'u_nora', { title: 'Bad track', trackIds: ['missing'] })
		).rejects.toThrow(/Track not found/);
	});
});
