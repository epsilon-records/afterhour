import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { closeDb, createDb, type Db } from '../src/lib/server/db';
import { seedDemo } from '../src/lib/server/seed';
import { resetRateLimits } from '../src/lib/server/rateLimit';
import {
	getOwnNowPlayingPreferences,
	getPublicNowPlayingForUser,
	updateNowPlayingAndMoodRing
} from '../src/lib/server/nowPlaying';
import { createPost, getPost, getProfileByHandle } from '../src/lib/server/social';
import { voteOnVeilPost } from '../src/lib/server/veil';
import { NOW_PLAYING_TTL_SECONDS } from '../src/lib/nowPlaying';

process.env.DATABASE_URL = 'memory://afterhour-now-playing-test';

beforeEach(() => {
	resetRateLimits();
});

afterAll(async () => {
	await closeDb();
});

async function seeded(): Promise<Db> {
	const db = await createDb(':memory:');
	await seedDemo(db);
	const ts = new Date().toISOString();
	await db
		.prepare(
			`INSERT INTO tracks (id, artist_id, title, description, tags, audio_key, audio_mime, audio_bytes, duration_seconds, waveform, visibility, created_at)
			 VALUES (?, ?, ?, '', '', ?, 'audio/mpeg', 1024, 180, '[]', 'public', ?)`
		)
		.run('trk_np_pub', 'u_nora', 'Quiet Hours', 'audio/quiet.mp3', ts);
	await db
		.prepare(
			`INSERT INTO tracks (id, artist_id, title, description, tags, audio_key, audio_mime, audio_bytes, duration_seconds, waveform, visibility, created_at)
			 VALUES (?, ?, ?, '', '', ?, 'audio/mpeg', 1024, 120, '[]', 'private', ?)`
		)
		.run('trk_np_priv', 'u_nora', 'Private Draft', 'audio/draft.mp3', ts);
	return db;
}

describe('Privacy-safe opt-in Now Playing & Mood Ring', () => {
	it('defaults off and never leaks exact timestamps or private tracks', async () => {
		const db = await seeded();
		const prefs = await getOwnNowPlayingPreferences(db, 'u_nora');
		expect(prefs.now_playing_opt_in).toBe(false);
		expect(prefs.mood_ring_opt_in).toBe(false);
		expect(prefs.now_playing).toBeNull();
		expect(prefs.mood_ring).toBeNull();

		// Opt in to Now Playing; private track must be rejected.
		await expect(
			updateNowPlayingAndMoodRing(db, 'u_nora', {
				now_playing_opt_in: true,
				track_id: 'trk_np_priv'
			})
		).rejects.toMatchObject({ status: 400 });

		const nowMs = Date.now();
		const updated = await updateNowPlayingAndMoodRing(
			db,
			'u_nora',
			{
				now_playing_opt_in: true,
				track_id: 'trk_np_pub',
				mood_ring_opt_in: true,
				mood_ring_tone: 'indigo'
			},
			nowMs
		);
		expect(updated.now_playing?.title).toBe('Quiet Hours');
		expect(updated.mood_ring).toBe('indigo');
		expect(JSON.stringify(updated)).not.toContain('now_playing_updated_at');

		// Expires automatically after TTL with no history retained.
		const expired = await getPublicNowPlayingForUser(
			db,
			'u_nora',
			nowMs + (NOW_PLAYING_TTL_SECONDS + 5) * 1000
		);
		expect(expired.now_playing).toBeNull();

		// Disabling clears stored state immediately.
		const cleared = await updateNowPlayingAndMoodRing(
			db,
			'u_nora',
			{
				now_playing_opt_in: false,
				mood_ring_opt_in: false
			},
			nowMs
		);
		expect(cleared.now_playing).toBeNull();
		expect(cleared.mood_ring).toBeNull();
		expect(cleared.mood_ring_tone).toBeNull();
		const raw = await db
			.prepare(
				'SELECT now_playing_track_id, now_playing_updated_at, mood_ring_tone FROM users WHERE id = ?'
			)
			.get<{
				now_playing_track_id: string | null;
				now_playing_updated_at: string | null;
				mood_ring_tone: string | null;
			}>('u_nora');
		expect(raw).toEqual({
			now_playing_track_id: null,
			now_playing_updated_at: null,
			mood_ring_tone: null
		});
	});

	it('hides Mood Ring on Blind Hour / Veil posts before voting and shows it after reveal', async () => {
		const db = await seeded();
		await updateNowPlayingAndMoodRing(db, 'a_kite', {
			mood_ring_opt_in: true,
			mood_ring_tone: 'ember'
		});

		const profile = await getProfileByHandle(db, 'kite');
		expect(profile?.mood_ring).toBe('ember');

		const veilPostId = await createPost(db, 'a_kite', {
			body: 'Guess who made this chord progression.',
			veil: true
		});

		const beforeVote = await getPost(db, veilPostId, 'u_nora');
		expect(beforeVote?.veil_hidden).toBe(true);
		expect(beforeVote?.mood_ring).toBeNull();
		expect(JSON.stringify(beforeVote)).not.toContain('ember');

		await voteOnVeilPost(db, veilPostId, 'u_nora', 'agent');
		const afterVote = await getPost(db, veilPostId, 'u_nora');
		expect(afterVote?.veil_revealed).toBe(true);
		expect(afterVote?.mood_ring).toBe('ember');
	});
});
