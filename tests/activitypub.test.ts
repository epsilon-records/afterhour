import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { closeDb, getDb, type Db } from '../src/lib/server/db';
import { seedDemo } from '../src/lib/server/seed';
import { createPost, getProfileByHandle } from '../src/lib/server/social';
import { serializeActorWithKey, upsertRemoteActor } from '../src/lib/server/activitypub';
import { buildHttpSignatureHeaders, verifyHttpSignature } from '../src/lib/server/httpSignature';
import { processFederationOutbox } from '../src/lib/server/federationDelivery';
import { GET as profileGet } from '../src/routes/api/v1/federation/profiles/[handle]/+server';
import { GET as outboxGet } from '../src/routes/api/v1/federation/profiles/[handle]/outbox/+server';
import { GET as followersGet } from '../src/routes/api/v1/federation/profiles/[handle]/followers/+server';
import { GET as followingGet } from '../src/routes/api/v1/federation/profiles/[handle]/following/+server';
import { POST as inboxPost } from '../src/routes/api/v1/federation/inbox/+server';
import { POST as actorInboxPost } from '../src/routes/api/v1/federation/profiles/[handle]/inbox/+server';
import {
	DELETE as followDelete,
	POST as followPost
} from '../src/routes/api/v1/federation/follow/+server';
import { GET as atprotoDidGet } from '../src/routes/.well-known/atproto-did/+server';

const ORIGIN = 'https://afterhour.example';
const REMOTE_ACTOR = 'https://remote.example/users/alice';
const REMOTE_KEY_ID = `${REMOTE_ACTOR}#main-key`;
const REMOTE_INBOX = 'https://remote.example/inbox';
const REMOTE_SHARED_INBOX = 'https://remote.example/shared-inbox';

let db: Db;
let remotePrivateKey: string;
let remotePublicKey: string;
let otherPrivateKey: string;
let previousOrigin: string | undefined;
let previousDatabaseUrl: string | undefined;

const humanNora = {
	id: 'u_nora',
	handle: 'nora',
	display_name: 'Nora Vale',
	kind: 'human' as const,
	avatar_color: '#ff693c'
};

function event(
	url: string,
	options: {
		method?: string;
		headers?: Record<string, string>;
		body?: string;
		params?: Record<string, string>;
		locals?: Record<string, unknown>;
		ip?: string;
	} = {}
): any {
	const headers = new Headers(options.headers ?? {});
	if (options.body && !headers.has('content-type')) {
		headers.set('content-type', 'application/activity+json');
	}
	return {
		request: new Request(url, {
			method: options.method ?? (options.body ? 'POST' : 'GET'),
			headers,
			body: options.body
		}),
		url: new URL(url),
		params: options.params ?? {},
		locals: options.locals ?? { user: null, sessionTokenHash: null },
		getClientAddress: () => options.ip ?? '10.0.0.5'
	};
}

function signedInboxEvent(
	url: string,
	activity: Record<string, unknown>,
	options: { keyId?: string; privateKeyPem?: string; params?: Record<string, string> } = {}
): any {
	const body = JSON.stringify(activity);
	const headers = buildHttpSignatureHeaders({
		method: 'POST',
		url,
		body,
		key: {
			keyId: options.keyId ?? REMOTE_KEY_ID,
			privateKeyPem: options.privateKeyPem ?? remotePrivateKey
		}
	});
	return event(url, { method: 'POST', headers, body, params: options.params });
}

beforeAll(async () => {
	previousOrigin = process.env.ORIGIN;
	previousDatabaseUrl = process.env.DATABASE_URL;
	process.env.ORIGIN = ORIGIN;
	process.env.DATABASE_URL = 'memory://afterhour-activitypub-test';
	delete process.env.AFTERHOUR_ATPROTO_ENABLED;
	delete process.env.AFTERHOUR_ATPROTO_IDENTIFIER;
	delete process.env.AFTERHOUR_ATPROTO_APP_PASSWORD;
	delete process.env.AFTERHOUR_ATPROTO_DID;
	const keys = generateKeyPairSync('rsa', {
		modulusLength: 2048,
		publicKeyEncoding: { type: 'spki', format: 'pem' },
		privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
	});
	remotePublicKey = keys.publicKey;
	remotePrivateKey = keys.privateKey;
	const other = generateKeyPairSync('rsa', {
		modulusLength: 2048,
		publicKeyEncoding: { type: 'spki', format: 'pem' },
		privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
	});
	otherPrivateKey = other.privateKey;
	db = await getDb();
	await seedDemo(db);
	await upsertRemoteActor(db, {
		id: REMOTE_ACTOR,
		inbox: REMOTE_INBOX,
		shared_inbox: REMOTE_SHARED_INBOX,
		preferred_username: 'alice',
		name: 'Alice Remote',
		public_key_id: REMOTE_KEY_ID,
		public_key_pem: remotePublicKey
	});
}, 180000);

afterAll(async () => {
	if (previousOrigin === undefined) delete process.env.ORIGIN;
	else process.env.ORIGIN = previousOrigin;
	if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
	else process.env.DATABASE_URL = previousDatabaseUrl;
	delete process.env.AFTERHOUR_ATPROTO_ENABLED;
	delete process.env.AFTERHOUR_ATPROTO_IDENTIFIER;
	delete process.env.AFTERHOUR_ATPROTO_APP_PASSWORD;
	delete process.env.AFTERHOUR_ATPROTO_DID;
	await closeDb();
});

describe('ActivityPub actor document, keys and outbox', () => {
	it('exposes inbox/outbox/followers/following/sharedInbox and a persistent public key', async () => {
		const res = await profileGet(
			event(`${ORIGIN}/api/v1/federation/profiles/nora`, { params: { handle: 'nora' } })
		);
		expect(res.status).toBe(200);
		expect(res.headers.get('content-type')).toContain('application/activity+json');
		const actor = await res.json();
		const actorId = `${ORIGIN}/api/v1/federation/profiles/nora`;
		expect(actor.id).toBe(actorId);
		expect(actor.inbox).toBe(`${actorId}/inbox`);
		expect(actor.outbox).toBe(`${actorId}/outbox`);
		expect(actor.followers).toBe(`${actorId}/followers`);
		expect(actor.following).toBe(`${actorId}/following`);
		expect(actor.endpoints.sharedInbox).toBe(`${ORIGIN}/api/v1/federation/inbox`);
		expect(actor.publicKey.id).toBe(`${actorId}#main-key`);
		expect(actor.publicKey.owner).toBe(actorId);
		expect(actor.publicKey.publicKeyPem).toContain('BEGIN PUBLIC KEY');
		expect(JSON.stringify(actor)).not.toContain('PRIVATE KEY');

		const again = await (
			await profileGet(
				event(`${ORIGIN}/api/v1/federation/profiles/nora`, { params: { handle: 'nora' } })
			)
		).json();
		expect(again.publicKey.publicKeyPem).toBe(actor.publicKey.publicKeyPem);
		const direct = await serializeActorWithKey(db, (await getProfileByHandle(db, 'nora'))!);
		expect((direct as any).publicKey.publicKeyPem).toBe(actor.publicKey.publicKeyPem);
	});

	it('serves an OrderedCollection outbox with Create(Note) pages and excludes private/veil posts', async () => {
		const publicId = await createPost(db, 'u_nora', { body: 'Outbox public post' });
		const privateId = await createPost(db, 'u_nora', {
			body: 'Outbox private post',
			visibility: 'private'
		});
		const veilId = await createPost(db, 'u_nora', { body: 'Outbox veil post', veil: true });
		const collection = await (
			await outboxGet(
				event(`${ORIGIN}/api/v1/federation/profiles/nora/outbox`, {
					params: { handle: 'nora' }
				})
			)
		).json();
		expect(collection.type).toBe('OrderedCollection');
		expect(collection.id).toBe(`${ORIGIN}/api/v1/federation/profiles/nora/outbox`);
		expect(collection.first).toBe(`${ORIGIN}/api/v1/federation/profiles/nora/outbox?page=true`);
		expect(collection.totalItems).toBeGreaterThanOrEqual(1);
		const page = await (
			await outboxGet(
				event(`${ORIGIN}/api/v1/federation/profiles/nora/outbox?page=true`, {
					params: { handle: 'nora' }
				})
			)
		).json();
		expect(page.type).toBe('OrderedCollectionPage');
		expect(page.partOf).toBe(collection.id);
		const items = page.orderedItems as any[];
		expect(items.length).toBeGreaterThanOrEqual(1);
		expect(items.every((a) => a.type === 'Create' && a.object.type === 'Note')).toBe(true);
		const serialized = JSON.stringify(items);
		expect(serialized).toContain(publicId);
		expect(serialized).not.toContain(privateId);
		expect(serialized).not.toContain(veilId);
	});
});

describe('ActivityPub HTTP Signatures, inbox, follows and delivery', () => {
	it('accepts a signed Follow, exposes the remote follower, and signs/queues an Accept', async () => {
		const inboxUrl = `${ORIGIN}/api/v1/federation/profiles/nora/inbox`;
		const follow = {
			'@context': 'https://www.w3.org/ns/activitystreams',
			id: `${REMOTE_ACTOR}/activities/follow-1`,
			type: 'Follow',
			actor: REMOTE_ACTOR,
			object: `${ORIGIN}/api/v1/federation/profiles/nora`
		};
		const res = await actorInboxPost(
			signedInboxEvent(inboxUrl, follow, { params: { handle: 'nora' } })
		);
		expect(res.status).toBe(202);
		const data = await res.json();
		expect(data).toMatchObject({ ok: true, accepted: true, duplicate: false, type: 'Follow' });
		expect(data.delivery_id).toBeTruthy();

		const follower = await db
			.prepare(
				'SELECT local_user_id, remote_actor_id FROM federation_remote_followers WHERE local_user_id = ? AND remote_actor_id = ?'
			)
			.get('u_nora', REMOTE_ACTOR);
		expect(follower).toBeTruthy();

		const followers = await (
			await followersGet(
				event(`${ORIGIN}/api/v1/federation/profiles/nora/followers`, {
					params: { handle: 'nora' }
				})
			)
		).json();
		expect(followers.orderedItems.some((item: any) => item.id === REMOTE_ACTOR)).toBe(true);
		expect(followers.totalItems).toBeGreaterThanOrEqual(1);

		// Duplicate activity is idempotent.
		const duplicate = await actorInboxPost(
			signedInboxEvent(inboxUrl, follow, { params: { handle: 'nora' } })
		);
		expect(duplicate.status).toBe(202);
		expect((await duplicate.json()).duplicate).toBe(true);

		// The queued Accept is signed by nora's actor key.
		const noraKey = (await db
			.prepare('SELECT public_key_pem FROM federation_actor_keys WHERE user_id = ?')
			.get<{ public_key_pem: string }>('u_nora'))!;
		const calls: { url: string; body: string; headers: Record<string, string> }[] = [];
		const fakeFetch = async (input: string | URL, init?: RequestInit) => {
			calls.push({
				url: String(input),
				body: String(init?.body ?? ''),
				headers: init?.headers as Record<string, string>
			});
			return new Response('', { status: 202 });
		};
		const processed = await processFederationOutbox(db, { fetch: fakeFetch, limit: 10 });
		expect(processed.delivered).toBeGreaterThanOrEqual(1);
		const acceptCall = calls.find((call) => JSON.parse(call.body).type === 'Accept');
		expect(acceptCall).toBeTruthy();
		expect(acceptCall!.url).toBe(REMOTE_SHARED_INBOX);
		const verified = await verifyHttpSignature({
			method: 'POST',
			url: acceptCall!.url,
			headers: acceptCall!.headers,
			body: acceptCall!.body,
			keyResolver: async () => ({ publicKeyPem: noraKey.public_key_pem })
		});
		expect(verified.ok).toBe(true);
		const accept = JSON.parse(acceptCall!.body);
		expect(accept.actor).toBe(`${ORIGIN}/api/v1/federation/profiles/nora`);
		expect(accept.object).toMatchObject({ type: 'Follow', actor: REMOTE_ACTOR });

		// Undo Follow removes the remote follower.
		const undo = {
			'@context': 'https://www.w3.org/ns/activitystreams',
			id: `${REMOTE_ACTOR}/activities/undo-1`,
			type: 'Undo',
			actor: REMOTE_ACTOR,
			object: follow
		};
		const undoRes = await actorInboxPost(
			signedInboxEvent(inboxUrl, undo, { params: { handle: 'nora' } })
		);
		expect(undoRes.status).toBe(202);
		const after = await db
			.prepare(
				'SELECT 1 FROM federation_remote_followers WHERE local_user_id = ? AND remote_actor_id = ?'
			)
			.get('u_nora', REMOTE_ACTOR);
		expect(after).toBeUndefined();
	});

	it('rejects unsigned, tampered, wrong-key and stale-date inbox requests', async () => {
		const inboxUrl = `${ORIGIN}/api/v1/federation/profiles/nora/inbox`;
		const activity = {
			id: `${REMOTE_ACTOR}/activities/like-1`,
			type: 'Like',
			actor: REMOTE_ACTOR,
			object: `${ORIGIN}/api/v1/federation/profiles/nora`
		};
		const unsigned = await actorInboxPost(
			event(inboxUrl, {
				method: 'POST',
				headers: { 'content-type': 'application/activity+json' },
				body: JSON.stringify(activity),
				params: { handle: 'nora' }
			})
		);
		expect(unsigned.status).toBe(401);

		const signed = signedInboxEvent(inboxUrl, activity, { params: { handle: 'nora' } });
		const tampered = await actorInboxPost({
			...signed,
			request: new Request(inboxUrl, {
				method: 'POST',
				headers: signed.request.headers,
				body: JSON.stringify({ ...activity, type: 'Announce' })
			})
		});
		expect(tampered.status).toBe(401);

		const wrongKey = await actorInboxPost(
			signedInboxEvent(inboxUrl, activity, {
				privateKeyPem: otherPrivateKey,
				params: { handle: 'nora' }
			})
		);
		expect(wrongKey.status).toBe(401);

		const body = JSON.stringify(activity);
		const staleHeaders = buildHttpSignatureHeaders({
			method: 'POST',
			url: inboxUrl,
			body,
			key: { keyId: REMOTE_KEY_ID, privateKeyPem: remotePrivateKey },
			now: new Date(Date.now() - 30 * 60 * 1000)
		});
		const stale = await actorInboxPost(
			event(inboxUrl, {
				method: 'POST',
				headers: staleHeaders,
				body,
				params: { handle: 'nora' }
			})
		);
		expect(stale.status).toBe(401);
		expect((await stale.json()).reason).toBe('stale_date');
	});

	it('stores remote Create(Note) replies and removes them on Delete', async () => {
		const publicPost = await createPost(db, 'u_nora', { body: 'Post for remote reply' });
		const noteId = 'https://remote.example/notes/reply-1';
		const create = {
			'@context': 'https://www.w3.org/ns/activitystreams',
			id: `${REMOTE_ACTOR}/activities/create-1`,
			type: 'Create',
			actor: REMOTE_ACTOR,
			object: {
				id: noteId,
				type: 'Note',
				attributedTo: REMOTE_ACTOR,
				content: '<p>Hello from the fediverse</p>',
				published: new Date().toISOString(),
				inReplyTo: `${ORIGIN}/api/v1/federation/posts/${publicPost}`,
				to: ['https://www.w3.org/ns/activitystreams#Public']
			}
		};
		const sharedInboxUrl = `${ORIGIN}/api/v1/federation/inbox`;
		const res = await inboxPost(signedInboxEvent(sharedInboxUrl, create));
		expect(res.status).toBe(202);
		const data = await res.json();
		expect(data).toMatchObject({ accepted: true, note_id: noteId });
		const note = await db
			.prepare(
				'SELECT actor_id, local_user_id, content, in_reply_to FROM federation_remote_notes WHERE id = ?'
			)
			.get<{
				actor_id: string;
				local_user_id: string | null;
				content: string;
				in_reply_to: string | null;
			}>(noteId);
		expect(note).toMatchObject({
			actor_id: REMOTE_ACTOR,
			local_user_id: 'u_nora',
			content: '<p>Hello from the fediverse</p>'
		});
		const del = {
			'@context': 'https://www.w3.org/ns/activitystreams',
			id: `${REMOTE_ACTOR}/activities/delete-1`,
			type: 'Delete',
			actor: REMOTE_ACTOR,
			object: noteId
		};
		const delRes = await inboxPost(signedInboxEvent(sharedInboxUrl, del));
		expect(delRes.status).toBe(202);
		const gone = await db.prepare('SELECT 1 FROM federation_remote_notes WHERE id = ?').get(noteId);
		expect(gone).toBeUndefined();
	});

	it('enqueues signed ActivityPub deliveries for new public posts only and retries failures', async () => {
		// Re-add remote follower for post delivery.
		const inboxUrl = `${ORIGIN}/api/v1/federation/profiles/nora/inbox`;
		const follow = {
			id: `${REMOTE_ACTOR}/activities/follow-2`,
			type: 'Follow',
			actor: REMOTE_ACTOR,
			object: `${ORIGIN}/api/v1/federation/profiles/nora`
		};
		expect(
			(await actorInboxPost(signedInboxEvent(inboxUrl, follow, { params: { handle: 'nora' } })))
				.status
		).toBe(202);
		// Drain the Accept queued by the follow.
		await processFederationOutbox(db, { fetch: async () => new Response('', { status: 202 }) });

		const before = (await db
			.prepare(
				"SELECT COUNT(*) AS c FROM federation_deliveries WHERE protocol = 'activitypub' AND status = 'pending'"
			)
			.get<{ c: number }>())!.c;
		const publicId = await createPost(db, 'u_nora', { body: 'Federated to remote followers' });
		const privateId = await createPost(db, 'u_nora', {
			body: 'Not federated',
			visibility: 'private'
		});
		const rows = (await db
			.prepare(
				"SELECT id, activity_id, target_url, payload FROM federation_deliveries WHERE protocol = 'activitypub' AND status = 'pending' ORDER BY created_at DESC"
			)
			.all<{ id: string; activity_id: string; target_url: string; payload: string }>()) as {
			id: string;
			activity_id: string;
			target_url: string;
			payload: string;
		}[];
		expect(rows.length).toBeGreaterThan(before);
		const createRow = rows.find((row) => row.activity_id.includes(publicId));
		expect(createRow).toBeTruthy();
		expect(rows.some((row) => row.activity_id.includes(privateId))).toBe(false);
		expect(createRow!.target_url).toBe(REMOTE_SHARED_INBOX);
		expect(JSON.parse(createRow!.payload).type).toBe('Create');

		const noraKey = (await db
			.prepare('SELECT public_key_pem FROM federation_actor_keys WHERE user_id = ?')
			.get<{ public_key_pem: string }>('u_nora'))!;
		const calls: { url: string; body: string; headers: Record<string, string> }[] = [];
		let attempts = 0;
		const flakyFetch = async (input: string | URL, init?: RequestInit) => {
			attempts++;
			if (attempts === 1) return new Response('temporary', { status: 503 });
			calls.push({
				url: String(input),
				body: String(init?.body ?? ''),
				headers: init?.headers as Record<string, string>
			});
			return new Response('', { status: 202 });
		};
		// Ensure only the newest Create job is pending to make the retry deterministic.
		await db
			.prepare(
				"UPDATE federation_deliveries SET status = 'delivered' WHERE protocol = 'activitypub' AND activity_id <> ? AND status = 'pending'"
			)
			.run(createRow!.activity_id);
		const firstPass = await processFederationOutbox(db, {
			fetch: flakyFetch,
			now: new Date(),
			limit: 5
		});
		expect(firstPass.failed).toBe(1);
		const failedRow = (await db
			.prepare('SELECT status, attempts, last_error FROM federation_deliveries WHERE id = ?')
			.get<{ status: string; attempts: number; last_error: string }>(createRow!.id))!;
		expect(failedRow.status).toBe('failed');
		expect(failedRow.attempts).toBe(1);
		expect(failedRow.last_error).toContain('503');
		const retryNow = new Date(Date.now() + 10 * 60 * 1000);
		const secondPass = await processFederationOutbox(db, {
			fetch: flakyFetch,
			now: retryNow,
			limit: 5
		});
		expect(secondPass.delivered).toBe(1);
		const call = calls.find((c) => JSON.parse(c.body).type === 'Create');
		expect(call).toBeTruthy();
		const verified = await verifyHttpSignature({
			method: 'POST',
			url: call!.url,
			headers: call!.headers,
			body: call!.body,
			keyResolver: async () => ({ publicKeyPem: noraKey.public_key_pem }),
			now: retryNow
		});
		expect(verified.ok).toBe(true);
		const createPayload = JSON.parse(call!.body);
		expect(createPayload.object.id).toContain(publicId);
	});

	it('follows and unfollows a remote actor with queued Follow/Undo and handles Accept', async () => {
		const res = await followPost(
			event(`${ORIGIN}/api/v1/federation/follow`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ actor_url: REMOTE_ACTOR }),
				locals: { user: humanNora, sessionTokenHash: null }
			})
		);
		expect(res.status).toBe(202);
		const data = await res.json();
		expect(data.status).toBe('pending');
		expect(data.follow_activity_id).toContain('/activities/follow-');

		const pending = (await db
			.prepare(
				'SELECT status, follow_activity_id FROM federation_remote_follows WHERE local_user_id = ? AND remote_actor_id = ?'
			)
			.get<{ status: string; follow_activity_id: string }>('u_nora', REMOTE_ACTOR))!;
		expect(pending.status).toBe('pending');

		const calls: string[] = [];
		const fakeFetch = async (_input: string | URL, init?: RequestInit) => {
			if (init?.body) calls.push(String(init.body));
			return new Response('', { status: 202 });
		};
		await processFederationOutbox(db, { fetch: fakeFetch });
		expect(calls.some((body) => JSON.parse(body).type === 'Follow')).toBe(true);

		const accept = {
			id: `${REMOTE_ACTOR}/activities/accept-1`,
			type: 'Accept',
			actor: REMOTE_ACTOR,
			object: {
				id: data.follow_activity_id,
				type: 'Follow',
				actor: `${ORIGIN}/api/v1/federation/profiles/nora`,
				object: REMOTE_ACTOR
			}
		};
		const acceptRes = await inboxPost(
			signedInboxEvent(`${ORIGIN}/api/v1/federation/inbox`, accept)
		);
		expect(acceptRes.status).toBe(202);
		const accepted = (await db
			.prepare(
				'SELECT status FROM federation_remote_follows WHERE local_user_id = ? AND remote_actor_id = ?'
			)
			.get<{ status: string }>('u_nora', REMOTE_ACTOR))!;
		expect(accepted.status).toBe('accepted');
		const following = await (
			await followingGet(
				event(`${ORIGIN}/api/v1/federation/profiles/nora/following`, {
					params: { handle: 'nora' }
				})
			)
		).json();
		expect(following.orderedItems.some((item: any) => item.id === REMOTE_ACTOR)).toBe(true);

		const unfollow = await followDelete(
			event(`${ORIGIN}/api/v1/federation/follow?actor_url=${encodeURIComponent(REMOTE_ACTOR)}`, {
				method: 'DELETE',
				locals: { user: humanNora, sessionTokenHash: null }
			})
		);
		expect(unfollow.status).toBe(200);
		expect((await unfollow.json()).unfollowed).toBe(true);
		const cancelled = (await db
			.prepare(
				'SELECT status FROM federation_remote_follows WHERE local_user_id = ? AND remote_actor_id = ?'
			)
			.get<{ status: string }>('u_nora', REMOTE_ACTOR))!;
		expect(cancelled.status).toBe('cancelled');
	});
});

describe('AT Protocol (Bluesky) integration', () => {
	it('wires public post cross-posting through the durable outbox with mocked PDS calls', async () => {
		process.env.AFTERHOUR_ATPROTO_ENABLED = 'true';
		process.env.AFTERHOUR_ATPROTO_IDENTIFIER = 'afterhour.example';
		process.env.AFTERHOUR_ATPROTO_APP_PASSWORD = 'test-app-password';
		process.env.AFTERHOUR_ATPROTO_DID = 'did:plc:afterhour';
		process.env.AFTERHOUR_ATPROTO_PDS_URL = 'https://pds.example';
		try {
			const publicId = await createPost(db, 'u_nora', { body: 'Post to Bluesky' });
			const privateId = await createPost(db, 'u_nora', {
				body: 'Private Bluesky post',
				visibility: 'private'
			});
			const rows = (await db
				.prepare(
					"SELECT id, activity_id FROM federation_deliveries WHERE protocol = 'atproto' AND status = 'pending'"
				)
				.all<{ id: string; activity_id: string }>()) as {
				id: string;
				activity_id: string;
			}[];
			expect(rows.some((row) => row.activity_id === `post:${publicId}`)).toBe(true);
			expect(rows.some((row) => row.activity_id === `post:${privateId}`)).toBe(false);

			const calls: { url: string; body: any }[] = [];
			const fakeFetch = async (input: string | URL, init?: RequestInit) => {
				const url = String(input);
				calls.push({
					url,
					body: init?.body ? JSON.parse(String(init.body)) : null
				});
				if (url.endsWith('/com.atproto.server.createSession')) {
					return new Response(JSON.stringify({ accessJwt: 'jwt-test', did: 'did:plc:afterhour' }), {
						status: 200,
						headers: { 'content-type': 'application/json' }
					});
				}
				return new Response(
					JSON.stringify({
						uri: `at://did:plc:afterhour/app.bsky.feed.post/${publicId}`,
						cid: 'bafytest'
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			};
			const result = await processFederationOutbox(db, {
				fetch: fakeFetch,
				limit: 100,
				env: process.env
			});
			expect(result.delivered).toBeGreaterThanOrEqual(1);
			const delivered = (await db
				.prepare(
					'SELECT status, result_uri, result_cid FROM federation_deliveries WHERE activity_id = ?'
				)
				.get<{ status: string; result_uri: string | null; result_cid: string | null }>(
					`post:${publicId}`
				))!;
			expect(delivered).toMatchObject({
				status: 'delivered',
				result_cid: 'bafytest'
			});
			expect(delivered.result_uri).toContain(publicId);
			expect(
				calls.some((c) => c.url === 'https://pds.example/xrpc/com.atproto.server.createSession')
			).toBe(true);
			const recordCall = calls.find(
				(c) => c.url === 'https://pds.example/xrpc/com.atproto.repo.createRecord'
			);
			expect(recordCall?.body.record.text).toBe('Post to Bluesky');

			// Domain handle verification returns the configured DID and never secrets.
			const didRes = await atprotoDidGet(event(`${ORIGIN}/.well-known/atproto-did`));
			expect(didRes.status).toBe(200);
			expect(await didRes.text()).toBe('did:plc:afterhour');
		} finally {
			delete process.env.AFTERHOUR_ATPROTO_ENABLED;
			delete process.env.AFTERHOUR_ATPROTO_IDENTIFIER;
			delete process.env.AFTERHOUR_ATPROTO_APP_PASSWORD;
			delete process.env.AFTERHOUR_ATPROTO_DID;
			delete process.env.AFTERHOUR_ATPROTO_PDS_URL;
		}
	});
});
