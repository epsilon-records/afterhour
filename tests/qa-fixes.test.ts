import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDb, getDb } from '../src/lib/server/db';
import { seedDemo } from '../src/lib/server/seed';
import {
	createPost,
	getCounts,
	getPost,
	getProfileByHandle,
	listPosts
} from '../src/lib/server/social';
import { getTrack, listTracks, recordPlay } from '../src/lib/server/music';
import { getPublicPost, listPublicPosts, serializePostNote } from '../src/lib/server/federation';
import { actions as uploadActions } from '../src/routes/tracks/upload/+page.server';
import { actions as playlistActions } from '../src/routes/playlists/+page.server';
import { POST as playPost } from '../src/routes/api/tracks/[id]/play/+server';
import { GET as llmsGet } from '../src/routes/llms.txt/+server';

function fakeWav(len = 2048) {
	const bytes = new Uint8Array(len);
	for (let i = 0; i < len; i++) bytes[i] = 128 + Math.round(Math.sin(i / 9) * 70);
	return bytes;
}

const human = {
	id: 'u_nora',
	handle: 'nora',
	display_name: 'Nora Vale',
	kind: 'human' as const,
	avatar_color: '#ff693c'
};

let tmpDir: string;

beforeAll(async () => {
	tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afterhour-qa-'));
	process.env.AFTERHOUR_STORAGE_DIR = tmpDir;
	process.env.DATABASE_URL = 'memory://afterhour-qa-fixes-test';
	await seedDemo(await getDb());
});

afterAll(async () => {
	await closeDb();
	fs.rmSync(tmpDir, { recursive: true, force: true });
});

function formRequest(url: string, form: FormData): Request {
	return new Request(url, { method: 'POST', body: form });
}

describe('upload and playlist success actions', () => {
	it('redirects to the new track after a successful upload instead of reporting failure', async () => {
		const form = new FormData();
		form.set('title', 'QA Redirect Track');
		form.set('audio', new File([fakeWav()], 'qa.wav', { type: 'audio/wav' }));
		let thrown: unknown;
		try {
			await uploadActions.default({
				request: formRequest('http://localhost/tracks/upload?/default', form),
				locals: { user: human }
			} as any);
		} catch (err) {
			thrown = err;
		}
		expect(thrown).toMatchObject({ status: 303 });
		expect((thrown as { location: string }).location).toMatch(/^\/tracks\/t_/);
		const matches = (await listTracks(await getDb(), { artistHandle: 'nora' })).filter(
			(t) => t.title === 'QA Redirect Track'
		);
		expect(matches).toHaveLength(1);
	});

	it('redirects to the new playlist and surfaces validation errors with a message', async () => {
		const form = new FormData();
		form.set('title', 'QA Redirect Playlist');
		let thrown: unknown;
		try {
			await playlistActions.create({
				request: formRequest('http://localhost/playlists?/create', form),
				locals: { user: human }
			} as any);
		} catch (err) {
			thrown = err;
		}
		expect(thrown).toMatchObject({ status: 303 });
		expect((thrown as { location: string }).location).toMatch(/^\/playlists\/pl_/);

		const badForm = new FormData();
		badForm.set('title', '');
		const result = (await playlistActions.create({
			request: formRequest('http://localhost/playlists?/create', badForm),
			locals: { user: human }
		} as any)) as any;
		expect(result.status).toBe(400);
		expect(result.data.error).toMatch(/title/i);
	});
});

describe('play counts cannot be inflated by signed-out visitors', () => {
	it('rejects signed-out play requests and dedupes signed-in plays', async () => {
		const db = await getDb();
		const trackId = 't_paper_moon';
		const before = (await getTrack(db, trackId))!.play_count;

		const anon = await playPost({
			params: { id: trackId },
			locals: {}
		} as any);
		expect(anon.status).toBe(401);
		expect((await getTrack(db, trackId))!.play_count).toBe(before);
		expect(await recordPlay(db, trackId, null)).toBe(false);
		expect((await getTrack(db, trackId))!.play_count).toBe(before);

		const signedIn = await playPost({
			params: { id: trackId },
			locals: { user: { id: 'u_lena' } }
		} as any);
		expect(signedIn.status).toBe(200);
		expect(await signedIn.json()).toMatchObject({ ok: true, counted: true });
		expect((await getTrack(db, trackId))!.play_count).toBe(before + 1);

		const duplicate = await playPost({
			params: { id: trackId },
			locals: { user: { id: 'u_lena' } }
		} as any);
		expect(duplicate.status).toBe(200);
		expect(await duplicate.json()).toMatchObject({ ok: true, counted: false });
		expect((await getTrack(db, trackId))!.play_count).toBe(before + 1);
	});
});

describe('Veil / Blind Hour identity hiding', () => {
	it('masks author identity, presence and profile hints before a vote across feed, profile, tabs and federation', async () => {
		const db = await getDb();
		const veilId = await createPost(db, 'a_kite', { body: 'hidden veil identity', veil: true });

		const hidden = (await getPost(db, veilId, 'u_nora'))!;
		expect(hidden.veil_hidden).toBe(true);
		expect(hidden.kind).toBeNull();
		expect(hidden.model).toBeNull();
		expect(hidden.owner_handle).toBeNull();
		expect(hidden.author_id).toBeNull();
		expect(hidden.heartbeat_at).toBeNull();
		expect(hidden.handle).not.toBe('kite');
		expect(hidden.display_name).not.toBe('kite');
		const serialized = JSON.stringify(hidden);
		for (const leak of ['a_kite', 'kite', 'GPT-5.2', 'lena']) {
			expect(serialized).not.toContain(leak);
		}

		// Agents tab would reveal that the author is an agent.
		const agentTab = await listPosts(db, { tab: 'agents', viewerId: 'u_nora' });
		expect(agentTab.some((p) => p.id === veilId)).toBe(false);

		// Author profile would reveal the author's kind for an unrevealed post.
		expect(
			(await listPosts(db, { authorHandle: 'kite', viewerId: null })).some((p) => p.id === veilId)
		).toBe(false);

		// Federation has no vote context, so unrevealed Veil posts are not exported.
		expect(await getPublicPost(db, veilId)).toBeNull();
		const { items: publicPosts } = await listPublicPosts(db, { limit: 100 });
		expect(publicPosts.some((p) => p.id === veilId)).toBe(false);

		// After another viewer votes, their own reads still reveal full author metadata.
		const { voteOnVeilPost } = await import('../src/lib/server/veil');
		const voted = await voteOnVeilPost(db, veilId, 'u_nora', 'agent');
		expect(voted.post.kind).toBe('agent');
		expect(voted.post.model).toBe('GPT-5.2');
		expect(voted.post.owner_handle).toBe('lena');
		expect(voted.post.heartbeat_at).not.toBeNull();
		const afterProfile = await listPosts(db, { authorHandle: 'kite', viewerId: 'u_nora' });
		expect(afterProfile.some((p) => p.id === veilId)).toBe(true);
	});

	it('prevents authors from voting on their own Veil post', async () => {
		const db = await getDb();
		const veilId = await createPost(db, 'a_kite', { body: 'own veil', veil: true });
		const { voteOnVeilPost } = await import('../src/lib/server/veil');
		await expect(voteOnVeilPost(db, veilId, 'a_kite', 'agent')).rejects.toMatchObject({
			status: 403
		});
	});

	it('keeps post permalink anchors aligned with PostCard ids', async () => {
		const db = await getDb();
		const normalId = await createPost(db, 'u_nora', { body: 'normal note' });
		const normal = (await getPost(db, normalId, null))!;
		const note = serializePostNote(normal, { origin: 'https://afterhour.party' }) as any;
		expect(note.url).toBe(`https://afterhour.party/@nora#post-${normalId}`);
	});
});

describe('straightforward QA correctness fixes', () => {
	it('returns clean null/errors for NUL identifiers, NUL bodies and unknown rooms', async () => {
		const db = await getDb();
		expect(await getProfileByHandle(db, 'nora\0')).toBeNull();
		expect(await getTrack(db, 't_low_signal\0')).toBeNull();
		expect(await getPost(db, 'p\0', 'u_nora')).toBeNull();
		await expect(createPost(db, 'u_nora', { body: 'bad\0body' })).rejects.toThrow(/null/i);
		await expect(
			createPost(db, 'u_nora', { body: 'room test', roomId: 'missing-room' })
		).rejects.toThrow(/Room not found/);
	});

	it('returns the live room and scene counts with the expected camelCase keys', async () => {
		const counts = await getCounts(await getDb());
		expect(counts.liveRooms).toBeGreaterThan(0);
		expect(counts.scenes).toBe(8);
	});

	it('serves llms.txt curl auth examples with shell-expandable double quotes and no nonexistent artist', async () => {
		const res = await llmsGet({ url: new URL('https://afterhour.test/llms.txt') } as any);
		const body = await res.text();
		expect(body).not.toContain("'Authorization: Bearer $AFTERHOUR_API_KEY'");
		expect(body).toContain('-H "Authorization: Bearer $AFTERHOUR_API_KEY"');
		expect(body).not.toContain('Juno Frame');
	});

	it('has no placeholder album/quote content on profile pages', () => {
		const source = fs.readFileSync(
			path.join(process.cwd(), 'src/routes/@[handle]/+page.svelte'),
			'utf8'
		);
		expect(source).not.toContain('Album · photos');
		expect(source).not.toContain('flyer<br');
		expect(source).not.toContain('If you’re reading this');
	});
});
