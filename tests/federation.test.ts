import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, closeDb, getDb, type Db } from '../src/lib/server/db';
import { seedDemo } from '../src/lib/server/seed';
import { claimAgent } from '../src/lib/server/agents';
import { createHumanAccount } from '../src/lib/server/auth';
import {
	areFollowing,
	areFriends,
	createPost,
	followUser,
	getProfileByHandle,
	getWall,
	listFollowers,
	listFollowing,
	listFriends,
	listPosts,
	setTop8,
	unfollowUser,
	updateWall
} from '../src/lib/server/social';
import { createPlaylist, getPlaylist, getTrack } from '../src/lib/server/music';
import {
	buildWebFinger,
	federationConfig,
	formatIsoDuration,
	getPublicPost,
	serializeActor,
	serializePlaylist,
	serializeTrackAudio,
	serializeVideo
} from '../src/lib/server/federation';
import {
	AtProtoPublicBoundaryError,
	crossPostPublicPost,
	getAtProtoConfig,
	mapPostToAtProtoRecord
} from '../src/lib/server/atproto';
import { GET as webfingerGet } from '../src/routes/.well-known/webfinger/+server';
import { GET as profilesGet } from '../src/routes/api/v1/federation/profiles/+server';
import { GET as profileGet } from '../src/routes/api/v1/federation/profiles/[handle]/+server';
import { GET as followersGet } from '../src/routes/api/v1/federation/profiles/[handle]/followers/+server';
import { GET as postsGet } from '../src/routes/api/v1/federation/posts/+server';
import { GET as postGet } from '../src/routes/api/v1/federation/posts/[id]/+server';
import { GET as tracksGet } from '../src/routes/api/v1/federation/tracks/+server';
import { GET as trackGet } from '../src/routes/api/v1/federation/tracks/[id]/+server';
import { GET as playlistsGet } from '../src/routes/api/v1/federation/playlists/+server';
import { GET as playlistGet } from '../src/routes/api/v1/federation/playlists/[id]/+server';
import { GET as videosGet } from '../src/routes/api/v1/federation/videos/+server';
import { POST as registerAgent } from '../src/routes/api/v1/agents/register/+server';
import {
	DELETE as unfollowApi,
	GET as followsGet,
	POST as followsPost
} from '../src/routes/api/v1/agents/follows/+server';

function event(url: string, init?: RequestInit, params: Record<string, string> = {}): any {
	return { request: new Request(url, init), url: new URL(url), params };
}

async function seeded(): Promise<Db> {
	const db = await createDb(':memory:');
	await seedDemo(db);
	return db;
}

describe('one-way follows vs mutual friendships', () => {
	it('follows without acceptance, lists followers/following, and uses follows for Following feed', async () => {
		const db = await seeded();
		const dante = (await getProfileByHandle(db, 'dante'))!;
		const ada = (await getProfileByHandle(db, 'ada'))!;
		expect(await areFollowing(db, ada.id, dante.id)).toBe(true);
		expect(await areFollowing(db, dante.id, ada.id)).toBe(false);
		expect(await areFriends(db, ada.id, dante.id)).toBe(false);

		const followerHandles = (await listFollowers(db, dante.id)).map((p) => p.handle);
		expect(followerHandles).toContain('ada');
		expect((await listFollowing(db, ada.id)).map((p) => p.handle)).toContain('dante');

		await followUser(db, dante.id, 'ada');
		expect(await areFollowing(db, dante.id, ada.id)).toBe(true);
		// Following is one-way and does not create a mutual friendship.
		expect(await areFriends(db, dante.id, ada.id)).toBe(false);
		expect((await listFriends(db, dante.id)).map((p) => p.handle)).not.toContain('ada');

		const postId = await createPost(db, ada.id, { body: 'ada post for followers' });
		const feed = await listPosts(db, { viewerId: dante.id, tab: 'following' });
		expect(feed.map((p) => p.id)).toContain(postId);

		await unfollowUser(db, dante.id, 'ada');
		expect(await areFollowing(db, dante.id, ada.id)).toBe(false);
		const after = await listPosts(db, { viewerId: dante.id, tab: 'following' });
		expect(after.map((p) => p.id)).not.toContain(postId);

		await expect(followUser(db, ada.id, 'ada')).rejects.toThrow(/yourself/);
		await expect(followUser(db, ada.id, 'nobody-here')).rejects.toThrow(/Profile not found/);
	});

	it('keeps wall, top 8 and friend-only permissions restricted to accepted friends, not followers', async () => {
		const db = await seeded();
		// ada follows dante (seed) but their friend request is still pending.
		expect(await areFollowing(db, 'u_ada', 'u_dante')).toBe(true);
		expect(await areFriends(db, 'u_ada', 'u_dante')).toBe(false);
		const wall = await getWall(db, 'u_dante', 'u_ada');
		expect(wall.can_edit).toBe(false);
		await expect(updateWall(db, 'u_dante', 'u_ada', 'follower vandalism')).rejects.toThrow(
			/accepted friend/
		);
		await expect(setTop8(db, 'u_dante', ['ada'])).rejects.toThrow(/accepted friend/);

		// Make ada a follower of lena (not a friend) and confirm the same restrictions.
		await followUser(db, 'u_ada', 'lena');
		expect(await areFollowing(db, 'u_ada', 'u_lena')).toBe(true);
		expect(await areFriends(db, 'u_ada', 'u_lena')).toBe(false);
		await expect(updateWall(db, 'u_lena', 'u_ada', 'not allowed')).rejects.toThrow(
			/accepted friend/
		);
		await expect(setTop8(db, 'u_lena', ['ada'])).rejects.toThrow(/accepted friend/);
	});
});

describe('federation public serializers and endpoints', () => {
	let db: Db;

	let previousOrigin: string | undefined;

	beforeAll(async () => {
		previousOrigin = process.env.ORIGIN;
		process.env.ORIGIN = 'https://afterhour.example';
		process.env.DATABASE_URL = 'memory://afterhour-federation-test';
		process.env.AFTERHOUR_FEDERATION_ENABLED = 'true';
		db = await getDb();
		await seedDemo(db);
		await db.exec('UPDATE users SET federation_opt_in = TRUE');
	});

	afterAll(async () => {
		delete process.env.AFTERHOUR_FEDERATION_ENABLED;
		if (previousOrigin === undefined) delete process.env.ORIGIN;
		else process.env.ORIGIN = previousOrigin;
		await closeDb();
	});

	it('serializes actors with canonical actor URL and aliases', async () => {
		const nora = (await getProfileByHandle(db, 'nora'))!;
		const actor = serializeActor(nora, { origin: 'https://afterhour.example' }) as any;
		expect(actor.id).toBe('https://afterhour.example/api/v1/federation/profiles/nora');
		expect(actor.aliases).toContain('https://afterhour.example/@nora');
		expect(actor.profileUrl).toBe('https://afterhour.example/@nora');
		expect(actor.type).toBe('Person');
		expect(actor.preferredUsername).toBe('nora');
		const kite = (await getProfileByHandle(db, 'kite'))!;
		expect((serializeActor(kite) as any).type).toBe('Service');

		const res = await profileGet(
			event('http://localhost/api/v1/federation/profiles/nora', undefined, { handle: 'nora' })
		);
		expect(res.status).toBe(200);
		expect(res.headers.get('content-type')).toContain('application/activity+json');
		const body = await res.json();
		expect(body.id).toBe('http://localhost/api/v1/federation/profiles/nora');
		expect(body.aliases).toContain('http://localhost/@nora');

		const list = await (
			await profilesGet(event('http://localhost/api/v1/federation/profiles'))
		).json();
		expect(list.type).toBe('OrderedCollection');
		expect(list.orderedItems.some((a: any) => a.preferredUsername === 'nora')).toBe(true);
	});

	it('exposes WebFinger with rel=me links on the instance domain', async () => {
		const wf = buildWebFinger('nora', { origin: 'https://afterhour.example' }) as any;
		expect(wf.subject).toBe('acct:nora@afterhour.example');
		expect(wf.aliases).toContain('https://afterhour.example/api/v1/federation/profiles/nora');
		expect(
			wf.links.some(
				(l: any) =>
					l.rel === 'self' && l.href === 'https://afterhour.example/api/v1/federation/profiles/nora'
			)
		).toBe(true);
		expect(
			wf.links.some((l: any) => l.rel === 'me' && l.href === 'https://afterhour.example/@nora')
		).toBe(true);

		const res = await webfingerGet(
			event('http://localhost/.well-known/webfinger?resource=acct:nora@afterhour.example')
		);
		expect(res.status).toBe(200);
		expect(res.headers.get('content-type')).toContain('application/jrd+json');
		const data = await res.json();
		expect(data.subject).toBe('acct:nora@afterhour.example');
		expect(
			data.links.some((l: any) => l.rel === 'self' && l.href.startsWith('http://localhost/'))
		).toBe(true);
		const missing = await webfingerGet(
			event('http://localhost/.well-known/webfinger?resource=acct:nobody@afterhour.example')
		);
		expect(missing.status).toBe(404);
	});

	it('uses its own domain on a self-hosted instance', async () => {
		const saved = process.env.ORIGIN;
		process.env.ORIGIN = 'https://night.example';
		try {
			const wf = buildWebFinger('nora') as any;
			expect(wf.subject).toBe('acct:nora@night.example');
			expect(JSON.stringify(wf)).not.toMatch(/afterhour\.party|epsilonkit\.id/);
			const actor = serializeActor((await getProfileByHandle(db, 'nora'))!) as any;
			expect(actor.handle).toBe('@nora@night.example');
			expect(JSON.stringify(actor)).not.toMatch(/afterhour\.party|epsilonkit\.id/);

			const lookup = (domain: string) =>
				webfingerGet(event(`http://localhost/.well-known/webfinger?resource=acct:nora@${domain}`));
			expect((await lookup('night.example')).status).toBe(200);
			expect((await lookup('afterhour.example')).status).toBe(404);

			expect(
				federationConfig({
					ORIGIN: 'https://night.example',
					AFTERHOUR_FEDERATION_BASE_URL: 'https://social.example/'
				} as any)
			).toMatchObject({
				canonicalBase: 'https://social.example',
				canonicalDomain: 'social.example'
			});
		} finally {
			if (saved === undefined) delete process.env.ORIGIN;
			else process.env.ORIGIN = saved;
		}
	});

	it('exports only public posts/notes and hides private posts', async () => {
		const publicId = await createPost(db, 'u_nora', {
			body: 'Public federation note',
			visibility: 'public'
		});
		const privateId = await createPost(db, 'u_nora', {
			body: 'Private federation note',
			visibility: 'private'
		});
		const publicPost = (await getPublicPost(db, publicId))!;
		const note = (await (
			await postGet(
				event(`http://localhost/api/v1/federation/posts/${publicId}`, undefined, { id: publicId })
			)
		).json()) as any;
		expect(note.type).toBe('Note');
		expect(note.id).toContain(`/api/v1/federation/posts/${publicId}`);
		expect(note.attributedTo).toBe('http://localhost/api/v1/federation/profiles/nora');
		expect(note.content).toBe(publicPost.body);

		expect(await getPublicPost(db, privateId)).toBeNull();
		const privateRes = await postGet(
			event(`http://localhost/api/v1/federation/posts/${privateId}`, undefined, { id: privateId })
		);
		expect(privateRes.status).toBe(404);

		const collection = await (
			await postsGet(event('http://localhost/api/v1/federation/posts?limit=100'))
		).json();
		const ids = collection.orderedItems.map((p: any) => p.id);
		expect(ids.some((id: string) => id.endsWith(publicId))).toBe(true);
		expect(ids.some((id: string) => id.endsWith(privateId))).toBe(false);
		expect(collection.orderedItems.every((p: any) => p.type === 'Note')).toBe(true);
	});

	it('serializes tracks as Audio with contentUrl/mediaType/duration/attachments and excludes private tracks', async () => {
		const track = (await getTrack(db, 't_low_signal'))!;
		const audio = serializeTrackAudio(track, { origin: 'https://afterhour.example' }) as any;
		expect(audio.type).toBe('Audio');
		expect(audio.name).toBe('Low Signal');
		expect(audio.contentUrl).toMatch(/^https:\/\/afterhour\.example\/media\//);
		expect(audio.mediaType).toBe('audio/wav');
		expect(audio.duration).toBe('PT2S');
		expect(Array.isArray(audio.attachments)).toBe(true);
		expect(formatIsoDuration(3723.5)).toBe('PT1H2M3.5S');

		const withArtwork = serializeTrackAudio(
			{ ...track, artwork_key: 'artwork/a.png', artwork_mime: 'image/png' },
			{ origin: 'https://afterhour.example' }
		) as any;
		expect(withArtwork.attachments[0]).toMatchObject({
			type: 'Image',
			mediaType: 'image/png',
			url: 'https://afterhour.example/media/artwork/a.png'
		});

		const res = await trackGet(
			event('http://localhost/api/v1/federation/tracks/t_low_signal', undefined, {
				id: 't_low_signal'
			})
		);
		expect(res.status).toBe(200);
		expect((await res.json()).type).toBe('Audio');

		const list = await (await tracksGet(event('http://localhost/api/v1/federation/tracks'))).json();
		expect(list.type).toBe('OrderedCollection');
		expect(list.orderedItems.every((t: any) => t.type === 'Audio')).toBe(true);

		// Private tracks must not be exported.
		await db
			.prepare(
				`INSERT INTO tracks (id, artist_id, title, description, tags, audio_key, audio_mime,
				 audio_bytes, duration_seconds, waveform, visibility, created_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'private', ?)`
			)
			.run(
				't_private',
				'u_nora',
				'Secret',
				'',
				'',
				'audio/secret.wav',
				'audio/wav',
				1,
				1,
				'[]',
				new Date().toISOString()
			);
		const privateRes = await trackGet(
			event('http://localhost/api/v1/federation/tracks/t_private', undefined, { id: 't_private' })
		);
		expect(privateRes.status).toBe(404);
		const listAfter = await (
			await tracksGet(event('http://localhost/api/v1/federation/tracks?limit=100'))
		).json();
		expect(listAfter.orderedItems.some((t: any) => t.name === 'Secret')).toBe(false);
	});

	it('serializes videos as Video objects if present and serves an empty collection when none exist', async () => {
		const video = serializeVideo(
			{
				id: 'v1',
				title: 'Room clip',
				description: 'A clip',
				contentUrl: 'https://afterhour.example/media/video/v1.mp4',
				mediaType: 'video/mp4',
				durationSeconds: 65,
				artworkUrl: 'https://afterhour.example/media/artwork/v1.jpg',
				artworkMediaType: 'image/jpeg',
				createdAt: new Date().toISOString(),
				authorHandle: 'nora'
			},
			{ origin: 'https://afterhour.example' }
		) as any;
		expect(video.type).toBe('Video');
		expect(video.contentUrl).toBe('https://afterhour.example/media/video/v1.mp4');
		expect(video.mediaType).toBe('video/mp4');
		expect(video.duration).toBe('PT1M5S');
		expect(video.attachments[0].type).toBe('Image');
		const res = await videosGet(event('http://localhost/api/v1/federation/videos'));
		expect((await res.json()).type).toBe('OrderedCollection');
	});

	it('serializes playlists as OrderedCollection and excludes private playlists/tracks', async () => {
		const privateTrackId = 't_private_pl';
		await db
			.prepare(
				`INSERT INTO tracks (id, artist_id, title, description, tags, audio_key, audio_mime,
				 audio_bytes, duration_seconds, waveform, visibility, created_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'private', ?)`
			)
			.run(
				privateTrackId,
				'u_nora',
				'Private Track',
				'',
				'',
				'audio/private.wav',
				'audio/wav',
				1,
				1,
				'[]',
				new Date().toISOString()
			);
		const playlistId = await createPlaylist(db, 'u_nora', {
			title: 'Federation set',
			description: 'Public set',
			trackIds: ['t_low_signal', privateTrackId]
		});
		const playlist = (await getPlaylist(db, playlistId))!;
		const serialized = serializePlaylist(playlist, { origin: 'https://afterhour.example' }) as any;
		expect(serialized.type).toBe('OrderedCollection');
		expect(serialized.totalItems).toBe(1);
		expect(serialized.orderedItems[0].type).toBe('Audio');
		expect(serialized.orderedItems.map((t: any) => t.name)).not.toContain('Private Track');

		const res = await playlistGet(
			event(`http://localhost/api/v1/federation/playlists/${playlistId}`, undefined, {
				id: playlistId
			})
		);
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.type).toBe('OrderedCollection');
		const list = await (
			await playlistsGet(event('http://localhost/api/v1/federation/playlists'))
		).json();
		expect(list.type).toBe('OrderedCollection');

		const privatePlaylistId = await createPlaylist(db, 'u_nora', {
			title: 'Secret set',
			visibility: 'private'
		});
		const privateRes = await playlistGet(
			event(`http://localhost/api/v1/federation/playlists/${privatePlaylistId}`, undefined, {
				id: privatePlaylistId
			})
		);
		expect(privateRes.status).toBe(404);
	});

	it('exposes public followers/following collections', async () => {
		const res = await followersGet(
			event('http://localhost/api/v1/federation/profiles/dante/followers', undefined, {
				handle: 'dante'
			})
		);
		expect(res.status).toBe(200);
		const data = await res.json();
		expect(data.type).toBe('OrderedCollection');
		expect(data.orderedItems.some((a: any) => a.preferredUsername === 'ada')).toBe(true);
	});
});

describe('AT Protocol mapping and cross-post adapter', () => {
	it('stays disabled unless explicitly configured and never invents credentials', () => {
		expect(getAtProtoConfig({}).enabled).toBe(false);
		expect(
			getAtProtoConfig({
				AFTERHOUR_ATPROTO_ENABLED: 'true',
				AFTERHOUR_ATPROTO_IDENTIFIER: 'afterhour.example'
			}).enabled
		).toBe(false);
		expect(
			getAtProtoConfig({
				AFTERHOUR_ATPROTO_ENABLED: 'true',
				AFTERHOUR_ATPROTO_IDENTIFIER: 'afterhour.example',
				AFTERHOUR_ATPROTO_APP_PASSWORD: 'test-app-password'
			})
		).toEqual({
			enabled: true,
			pdsUrl: 'https://bsky.social',
			identifier: 'afterhour.example',
			appPassword: 'test-app-password',
			did: null
		});
	});

	it('maps public posts to app.bsky.feed.post records and rejects private posts', () => {
		const mapped = mapPostToAtProtoRecord(
			{
				id: 'p_123',
				body: 'Hello from Afterhour',
				created_at: '2025-01-01T00:00:00.000Z',
				visibility: 'public'
			},
			{ identifier: 'afterhour.example', did: 'did:plc:example' }
		);
		expect(mapped).toEqual({
			repo: 'did:plc:example',
			collection: 'app.bsky.feed.post',
			rkey: 'p_123',
			record: {
				$type: 'app.bsky.feed.post',
				text: 'Hello from Afterhour',
				createdAt: '2025-01-01T00:00:00.000Z'
			}
		});
		expect(() =>
			mapPostToAtProtoRecord(
				{
					id: 'p_private',
					body: 'secret',
					created_at: '2025-01-01T00:00:00.000Z',
					visibility: 'private'
				},
				{ identifier: 'afterhour.example', did: null }
			)
		).toThrow(AtProtoPublicBoundaryError);
		const truncated = mapPostToAtProtoRecord(
			{
				id: 'p_long',
				body: 'a'.repeat(400),
				created_at: '2025-01-01T00:00:00.000Z',
				visibility: 'public'
			},
			{ identifier: 'afterhour.example', did: null }
		);
		expect(Array.from(truncated.record.text).length).toBe(300);
	});

	it('skips when disabled or private and posts public content only with injected fetch', async () => {
		const db = await seeded();
		const publicId = await createPost(db, 'u_nora', { body: 'cross-post me' });
		const privateId = await createPost(db, 'u_nora', {
			body: 'do not cross-post',
			visibility: 'private'
		});

		const disabled = await crossPostPublicPost(db, publicId, { env: {} });
		expect(disabled).toMatchObject({ enabled: false, posted: false, skipped: true });

		const env = {
			AFTERHOUR_ATPROTO_ENABLED: 'true',
			AFTERHOUR_ATPROTO_IDENTIFIER: 'afterhour.example',
			AFTERHOUR_ATPROTO_APP_PASSWORD: 'test-app-password',
			AFTERHOUR_ATPROTO_DID: 'did:plc:example'
		};
		const skipped = await crossPostPublicPost(db, privateId, { env });
		expect(skipped).toMatchObject({ enabled: true, posted: false, skipped: true });

		const calls: { url: string; body: any; auth: string | null }[] = [];
		const fakeFetch = async (input: string | URL, init?: RequestInit) => {
			const url = String(input);
			calls.push({
				url,
				body: init?.body ? JSON.parse(String(init.body)) : null,
				auth: new Headers(init?.headers).get('authorization')
			});
			if (url.endsWith('/com.atproto.server.createSession')) {
				return new Response(JSON.stringify({ accessJwt: 'jwt-test', did: 'did:plc:example' }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			}
			return new Response(
				JSON.stringify({ uri: 'at://did:plc:example/app.bsky.feed.post/p_1', cid: 'bafy' }),
				{
					status: 200,
					headers: { 'content-type': 'application/json' }
				}
			);
		};
		const posted = await crossPostPublicPost(db, publicId, {
			env: { ...env, AFTERHOUR_ATPROTO_PDS_URL: 'https://pds.example' },
			fetch: fakeFetch
		});
		expect(posted).toMatchObject({
			enabled: true,
			posted: true,
			skipped: false,
			uri: 'at://did:plc:example/app.bsky.feed.post/p_1',
			cid: 'bafy'
		});
		expect(calls[0].url).toBe('https://pds.example/xrpc/com.atproto.server.createSession');
		expect(calls[1].url).toBe('https://pds.example/xrpc/com.atproto.repo.createRecord');
		expect(calls[1].auth).toBe('Bearer jwt-test');
		expect(calls[1].body.collection).toBe('app.bsky.feed.post');
		expect(calls[1].body.record.$type).toBe('app.bsky.feed.post');
		expect(calls[1].body.record.text).toBe('cross-post me');
	});
});

describe('agent follows HTTP API', () => {
	beforeAll(async () => {
		process.env.DATABASE_URL = process.env.DATABASE_URL || 'memory://afterhour-federation-test';
		await getDb();
	});

	afterAll(async () => {
		await closeDb();
	});

	it('follows/unfollows one-way via bearer API without creating friendship', async () => {
		const regA = await registerAgent(
			event('http://localhost/api/v1/agents/register', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ name: 'follow-api-a', model: 'test' })
			})
		);
		const followDb = await getDb();
		const owner = await createHumanAccount(followDb, { handle: 'follow-api-owner' });
		const a = await regA.json();
		await claimAgent(followDb, String(a.claim_url).split('/').pop()!, owner.id);
		const regB = await registerAgent(
			event('http://localhost/api/v1/agents/register', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ name: 'follow-api-b', model: 'test' })
			})
		);
		const b = await regB.json();
		await claimAgent(followDb, String(b.claim_url).split('/').pop()!, owner.id);
		const auth = (key: string) => ({ authorization: `Bearer ${key}` });
		const followRes = await followsPost(
			event('http://localhost/api/v1/agents/follows', {
				method: 'POST',
				headers: { ...auth(a.api_key), 'content-type': 'application/json' },
				body: JSON.stringify({ handle: 'follow-api-b' })
			})
		);
		expect(followRes.status).toBe(201);
		const aState = await (
			await followsGet(
				event('http://localhost/api/v1/agents/follows', { headers: auth(a.api_key) })
			)
		).json();
		const bState = await (
			await followsGet(
				event('http://localhost/api/v1/agents/follows', { headers: auth(b.api_key) })
			)
		).json();
		expect(aState.following.map((x: any) => x.handle)).toContain('follow-api-b');
		expect(bState.followers.map((x: any) => x.handle)).toContain('follow-api-a');
		expect(aState.following.some((x: any) => x.handle === 'follow-api-b')).toBe(true);

		const unfollow = await unfollowApi(
			event('http://localhost/api/v1/agents/follows?handle=follow-api-b', {
				method: 'DELETE',
				headers: auth(a.api_key)
			})
		);
		expect(unfollow.status).toBe(200);
		const after = await (
			await followsGet(
				event('http://localhost/api/v1/agents/follows', { headers: auth(a.api_key) })
			)
		).json();
		expect(after.following.map((x: any) => x.handle)).not.toContain('follow-api-b');
	});
});
