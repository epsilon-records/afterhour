import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { Db } from './db';
import type { PostView, Profile } from '$lib/types';
import { StatusError } from './errors';
import { normalizeHandle } from './handles';
import { linkedHandles } from './identity';
import {
	ACTIVITYSTREAMS_CONTEXT,
	federationConfig,
	serializeActor,
	serializePostNote
} from './federation';
import {
	buildHttpSignatureHeaders,
	verifyHttpSignature,
	type SignatureKeyResolver
} from './httpSignature';
import { enqueueFederationDelivery } from './federationQueue';

export const ACTIVITY_PUBLIC = 'https://www.w3.org/ns/activitystreams#Public';
export const MAX_REMOTE_ACTOR_BYTES = 256 * 1024;
export const REMOTE_ACTOR_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface FederationDeps {
	fetch?: FetchLike;
	now?: Date;
	/** Allow tests to explicitly permit localhost/private hosts. */
	allowPrivateHosts?: boolean;
}

export interface ActorKeyRow {
	user_id: string;
	public_key_pem: string;
	private_key_pem: string;
	created_at: string;
}

export interface RemoteActorRow {
	id: string;
	inbox: string;
	shared_inbox: string | null;
	preferred_username: string | null;
	name: string | null;
	domain: string | null;
	public_key_id: string | null;
	public_key_pem: string | null;
	fetched_at: string;
	created_at: string;
}

export interface RemoteActorInput {
	id: string;
	inbox: string;
	shared_inbox?: string | null;
	preferred_username?: string | null;
	name?: string | null;
	domain?: string | null;
	public_key_id?: string | null;
	public_key_pem?: string | null;
}

export interface ActorIdentity {
	actorId: string;
	keyId: string;
	profileUrl: string;
	handle: string;
	linked: ReadonlySet<string>;
}

export async function getOrCreateActorKey(
	db: Db,
	userId: string,
	now = new Date()
): Promise<ActorKeyRow> {
	const existing = await db
		.prepare(
			'SELECT user_id, public_key_pem, private_key_pem, created_at FROM federation_actor_keys WHERE user_id = ?'
		)
		.get<ActorKeyRow>(userId);
	if (existing) return existing;
	const { publicKey, privateKey } = generateKeyPairSync('rsa', {
		modulusLength: 2048,
		publicKeyEncoding: { type: 'spki', format: 'pem' },
		privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
	});
	const createdAt = now.toISOString();
	const inserted = await db
		.prepare(
			`INSERT INTO federation_actor_keys (user_id, public_key_pem, private_key_pem, created_at)
			 VALUES (?, ?, ?, ?) ON CONFLICT (user_id) DO NOTHING`
		)
		.run(userId, publicKey, privateKey, createdAt);
	if (inserted.changes === 0) {
		const raced = await db
			.prepare(
				'SELECT user_id, public_key_pem, private_key_pem, created_at FROM federation_actor_keys WHERE user_id = ?'
			)
			.get<ActorKeyRow>(userId);
		if (raced) return raced;
	}
	return {
		user_id: userId,
		public_key_pem: publicKey,
		private_key_pem: privateKey,
		created_at: createdAt
	};
}

export async function getActorKey(db: Db, userId: string): Promise<ActorKeyRow | null> {
	return (
		(await db
			.prepare(
				'SELECT user_id, public_key_pem, private_key_pem, created_at FROM federation_actor_keys WHERE user_id = ?'
			)
			.get<ActorKeyRow>(userId)) ?? null
	);
}

export async function actorIdentity(
	db: Db,
	handle: string,
	origin?: string
): Promise<ActorIdentity> {
	const normalized = normalizeHandle(handle);
	const linked = await linkedHandles(db, [normalized]);
	const baseOrigin = (origin || federationConfig().afterhourOrigin).replace(/\/+$/, '');
	const actorId = linked.has(normalized)
		? `${federationConfig().canonicalBase}/users/${encodeURIComponent(normalized)}`
		: `${baseOrigin}/api/v1/federation/profiles/${encodeURIComponent(normalized)}`;
	return {
		actorId,
		keyId: `${actorId}#main-key`,
		profileUrl: linked.has(normalized)
			? `${federationConfig().canonicalBase}/@${encodeURIComponent(normalized)}`
			: `${baseOrigin}/@${encodeURIComponent(normalized)}`,
		handle: normalized,
		linked
	};
}

export async function serializeActorWithKey(
	db: Db,
	profile: Profile,
	options: { origin?: string; linked?: ReadonlySet<string> } = {}
): Promise<Record<string, unknown>> {
	const linked = options.linked ?? (await linkedHandles(db, [profile.handle]));
	const key = await getOrCreateActorKey(db, profile.id);
	return serializeActor(profile, {
		origin: options.origin,
		linked,
		publicKeyPem: key.public_key_pem
	});
}

function allowPrivateDestinations(allowPrivateHosts = false): boolean {
	return (
		allowPrivateHosts ||
		process.env.NODE_ENV !== 'production' ||
		process.env.AFTERHOUR_FEDERATION_ALLOW_PRIVATE_HOSTS === 'true'
	);
}

function normalizeHostname(raw: string): string {
	const host = raw.trim().toLowerCase();
	return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
}

function isPrivateAddress(address: string): boolean {
	const host = normalizeHostname(address);
	if (
		host === 'localhost' ||
		host.endsWith('.localhost') ||
		host.endsWith('.local') ||
		host.endsWith('.internal')
	) {
		return true;
	}
	if (isIP(host) === 4) {
		const octets = host.split('.').map(Number);
		const [a, b] = octets;
		return (
			octets.some((n) => n < 0 || n > 255) ||
			a === 0 ||
			a === 10 ||
			a === 127 ||
			(a === 169 && b === 254) ||
			(a === 172 && b >= 16 && b <= 31) ||
			(a === 192 && b === 168)
		);
	}
	if (isIP(host) === 6) {
		const compressed = host.split('%')[0];
		if (compressed === '::1' || compressed === '::') return true;
		if (
			compressed.startsWith('fc') ||
			compressed.startsWith('fd') ||
			compressed.startsWith('fe80')
		) {
			return true;
		}
		const mappedDotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(compressed);
		if (mappedDotted) return isPrivateAddress(mappedDotted[1]);
		if (/^::ffff:[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(compressed)) return true;
	}
	return false;
}

function assertSafeRemoteUrl(raw: string, allowPrivateHosts = false): URL {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new StatusError('Invalid federation URL', 400);
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') {
		throw new StatusError('Federation URL must use http or https', 400);
	}
	if (url.username || url.password) {
		throw new StatusError('Federation URL must not include credentials', 400);
	}
	if (!allowPrivateDestinations(allowPrivateHosts) && isPrivateAddress(url.hostname)) {
		throw new StatusError('Federation URL must not target a private address', 400);
	}
	return url;
}

/** Validate an outbound federation destination, including DNS resolution in production. */
export async function assertSafeRemoteDestination(
	raw: string,
	allowPrivateHosts = false
): Promise<URL> {
	const url = assertSafeRemoteUrl(raw, allowPrivateHosts);
	if (allowPrivateDestinations(allowPrivateHosts)) return url;
	const host = normalizeHostname(url.hostname);
	if (isIP(host)) return url;
	let addresses: { address: string }[];
	try {
		addresses = await lookup(host, { all: true, verbatim: true });
	} catch {
		throw new StatusError('Federation URL could not be resolved', 502);
	}
	if (!addresses.length || addresses.some((entry) => isPrivateAddress(entry.address))) {
		throw new StatusError('Federation URL resolves to a private address', 400);
	}
	return url;
}

async function readLimitedResponseText(res: Response, maxBytes: number): Promise<string> {
	if (!res.body) {
		const text = await res.text();
		if (Buffer.byteLength(text, 'utf8') > maxBytes) {
			throw new StatusError('Remote actor document too large', 502);
		}
		return text;
	}
	const reader = res.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			total += value.byteLength;
			if (total > maxBytes) {
				await reader.cancel().catch(() => undefined);
				throw new StatusError('Remote actor document too large', 502);
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return new TextDecoder().decode(out);
}

export async function upsertRemoteActor(
	db: Db,
	input: RemoteActorInput,
	now = new Date()
): Promise<RemoteActorRow> {
	const at = now.toISOString();
	const domain = input.domain ?? new URL(input.id).host.toLowerCase();
	await db
		.prepare(
			`INSERT INTO federation_remote_actors
			 (id, inbox, shared_inbox, preferred_username, name, domain, public_key_id, public_key_pem,
			  fetched_at, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT (id) DO UPDATE SET
			   inbox = EXCLUDED.inbox, shared_inbox = EXCLUDED.shared_inbox,
			   preferred_username = EXCLUDED.preferred_username, name = EXCLUDED.name,
			   domain = EXCLUDED.domain, public_key_id = EXCLUDED.public_key_id,
			   public_key_pem = EXCLUDED.public_key_pem, fetched_at = EXCLUDED.fetched_at`
		)
		.run(
			input.id,
			input.inbox,
			input.shared_inbox ?? null,
			input.preferred_username ?? null,
			input.name ?? null,
			domain,
			input.public_key_id ?? null,
			input.public_key_pem ?? null,
			at,
			at
		);
	return (await getCachedRemoteActor(db, input.id))!;
}

export async function getCachedRemoteActor(db: Db, id: string): Promise<RemoteActorRow | null> {
	return (
		(await db
			.prepare(
				`SELECT id, inbox, shared_inbox, preferred_username, name, domain, public_key_id,
				        public_key_pem, fetched_at, created_at
				 FROM federation_remote_actors WHERE id = ?`
			)
			.get<RemoteActorRow>(id)) ?? null
	);
}

export function parseRemoteActorDocument(
	doc: Record<string, unknown>,
	fallbackUrl: string
): RemoteActorInput {
	const id = typeof doc.id === 'string' && doc.id ? doc.id : fallbackUrl;
	const inbox = typeof doc.inbox === 'string' ? doc.inbox : '';
	if (!inbox) throw new StatusError('Remote actor document has no inbox', 502);
	const endpoints =
		doc.endpoints && typeof doc.endpoints === 'object'
			? (doc.endpoints as Record<string, unknown>)
			: {};
	const sharedInbox =
		typeof endpoints.sharedInbox === 'string' && endpoints.sharedInbox
			? endpoints.sharedInbox
			: null;
	let publicKeyPem: string | null = null;
	let publicKeyId: string | null = null;
	const keys = Array.isArray(doc.publicKey) ? doc.publicKey : doc.publicKey ? [doc.publicKey] : [];
	for (const candidate of keys) {
		if (!candidate || typeof candidate !== 'object') continue;
		const key = candidate as Record<string, unknown>;
		if (typeof key.publicKeyPem === 'string' && key.publicKeyPem) {
			publicKeyPem = key.publicKeyPem;
			publicKeyId = typeof key.id === 'string' ? key.id : `${id}#main-key`;
			break;
		}
	}
	return {
		id,
		inbox,
		shared_inbox: sharedInbox,
		preferred_username: typeof doc.preferredUsername === 'string' ? doc.preferredUsername : null,
		name: typeof doc.name === 'string' ? doc.name : null,
		domain: new URL(id).host.toLowerCase(),
		public_key_id: publicKeyId,
		public_key_pem: publicKeyPem
	};
}

export async function fetchRemoteActor(
	db: Db,
	actorId: string,
	deps: FederationDeps = {}
): Promise<RemoteActorRow> {
	const url = await assertSafeRemoteDestination(actorId, deps.allowPrivateHosts);
	const fetchImpl = deps.fetch ?? globalThis.fetch;
	const res = await fetchImpl(url.toString(), {
		method: 'GET',
		headers: {
			accept:
				'application/activity+json, application/ld+json; profile="https://www.w3.org/ns/activitystreams"'
		},
		redirect: 'error',
		signal: AbortSignal.timeout(8000)
	});
	if (!res.ok) {
		await res.body?.cancel().catch(() => undefined);
		throw new StatusError(`Remote actor fetch failed (${res.status})`, 502);
	}
	const text = await readLimitedResponseText(res, MAX_REMOTE_ACTOR_BYTES);
	let doc: Record<string, unknown>;
	try {
		const parsed = JSON.parse(text);
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			throw new Error('not an object');
		}
		doc = parsed as Record<string, unknown>;
	} catch {
		throw new StatusError('Remote actor document is not valid JSON', 502);
	}
	const input = parseRemoteActorDocument(doc, actorId);
	// A document fetched from URL A may not claim authority over actor B and overwrite its cache.
	if (input.id !== actorId) {
		throw new StatusError('Remote actor document id does not match requested actor', 502);
	}
	await assertSafeRemoteDestination(input.inbox, deps.allowPrivateHosts);
	if (input.shared_inbox) {
		await assertSafeRemoteDestination(input.shared_inbox, deps.allowPrivateHosts);
	}
	return await upsertRemoteActor(db, input, deps.now ?? new Date());
}

export async function resolveRemoteActor(
	db: Db,
	actorId: string,
	deps: FederationDeps = {}
): Promise<RemoteActorRow> {
	const cached = await getCachedRemoteActor(db, actorId);
	if (cached) return cached;
	return await fetchRemoteActor(db, actorId, deps);
}

export async function resolveRemotePublicKey(
	db: Db,
	keyId: string,
	deps: FederationDeps = {},
	forceRefresh = false
): Promise<string | null> {
	const actorId = keyId.split('#')[0];
	const cached = await getCachedRemoteActor(db, actorId);
	const keyMatches = !cached || !cached.public_key_id || cached.public_key_id === keyId;
	const fresh = cached && Date.now() - Date.parse(cached.fetched_at) < REMOTE_ACTOR_CACHE_TTL_MS;
	if (!forceRefresh && cached?.public_key_pem && keyMatches && fresh) {
		return cached.public_key_pem;
	}
	try {
		const fetched = await fetchRemoteActor(db, actorId, deps);
		if (fetched.public_key_pem && (!fetched.public_key_id || fetched.public_key_id === keyId)) {
			return fetched.public_key_pem;
		}
		return cached?.public_key_pem ?? fetched.public_key_pem;
	} catch {
		return cached?.public_key_pem ?? null;
	}
}

export function createSignatureKeyResolver(
	db: Db,
	deps: FederationDeps = {},
	forceRefresh = false
): SignatureKeyResolver {
	return async (keyId) => ({
		publicKeyPem: await resolveRemotePublicKey(db, keyId, deps, forceRefresh)
	});
}

export async function verifyInboxRequest(
	db: Db,
	input: {
		method: string;
		url: URL;
		headers: Headers | Record<string, string | undefined>;
		body: string;
		deps?: FederationDeps;
	}
) {
	const deps = input.deps ?? {};
	let result = await verifyHttpSignature({
		method: input.method,
		url: input.url,
		headers: input.headers,
		body: input.body,
		keyResolver: createSignatureKeyResolver(db, deps, false),
		now: deps.now
	});
	// A remote actor may rotate keys while keeping the same keyId; retry once with a fresh fetch.
	if (
		!result.ok &&
		result.reason === 'invalid_signature' &&
		result.keyId &&
		(deps.fetch || !process.env.VITEST)
	) {
		result = await verifyHttpSignature({
			method: input.method,
			url: input.url,
			headers: input.headers,
			body: input.body,
			keyResolver: createSignatureKeyResolver(db, deps, true),
			now: deps.now
		});
	}
	return result;
}

function asString(value: unknown): string | null {
	return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function activityType(value: unknown): string {
	if (typeof value === 'string') return value;
	if (Array.isArray(value)) {
		for (const item of value) {
			if (typeof item === 'string') return item;
		}
	}
	return 'Unknown';
}

function objectId(value: unknown): string | null {
	if (typeof value === 'string') return value.trim() || null;
	if (value && typeof value === 'object') return asString((value as Record<string, unknown>).id);
	return null;
}

function extractActorHandleFromUrl(raw: string): string | null {
	const base = raw.replace(/#.*$/, '');
	try {
		const url = new URL(base);
		const parts = url.pathname
			.split('/')
			.filter(Boolean)
			.map((part) => decodeURIComponent(part));
		const marker = parts.findIndex((part) => part === 'profiles' || part === 'users');
		const candidate =
			marker >= 0 ? parts[marker + 1] : parts[0]?.startsWith('@') ? parts[0].slice(1) : undefined;
		return candidate ? normalizeHandle(candidate) : null;
	} catch {
		return null;
	}
}

async function localUserByActorRef(
	db: Db,
	ref: unknown
): Promise<{ id: string; handle: string; kind: string } | null> {
	const id = objectId(ref);
	if (!id) return null;
	const handle = extractActorHandleFromUrl(id);
	if (!handle) return null;
	return (
		(await db
			.prepare(
				`SELECT id, handle, kind FROM users
				 WHERE handle = ? AND suspended_at IS NULL`
			)
			.get<{ id: string; handle: string; kind: string }>(handle)) ?? null
	);
}

async function localUserByInReplyTo(
	db: Db,
	inReplyTo: unknown
): Promise<{ id: string; handle: string; kind: string } | null> {
	const ref = objectId(inReplyTo);
	if (!ref) return null;
	const match = /\/api\/v1\/federation\/posts\/([^/?#]+)/.exec(ref);
	if (!match) return null;
	const postId = decodeURIComponent(match[1]);
	return (
		(await db
			.prepare(
				`SELECT u.id, u.handle, u.kind FROM posts p JOIN users u ON u.id = p.author_id
				 WHERE p.id = ? AND p.hidden_at IS NULL AND u.suspended_at IS NULL
				   AND p.visibility = 'public' AND p.veil_enabled = FALSE`
			)
			.get<{ id: string; handle: string; kind: string }>(postId)) ?? null
	);
}

function contentFromNote(obj: Record<string, unknown>): string {
	const direct = asString(obj.content);
	if (direct) return direct;
	const map = obj.contentMap;
	if (map && typeof map === 'object') {
		for (const value of Object.values(map as Record<string, unknown>)) {
			if (typeof value === 'string' && value.trim()) return value.trim();
		}
	}
	return asString(obj.summary) ?? asString(obj.name) ?? '';
}

function isPublicAudience(object: Record<string, unknown>): boolean {
	const fields: unknown[] = [];
	for (const key of ['to', 'cc'] as const) {
		const value = object[key];
		if (Array.isArray(value)) fields.push(...value);
		else if (value !== undefined) fields.push(value);
	}
	return fields.some(
		(value) =>
			value === ACTIVITY_PUBLIC ||
			value === 'as:Public' ||
			value === 'Public' ||
			value === 'https://www.w3.org/ns/activitystreams#Public'
	);
}

function activityDigestId(activity: Record<string, unknown>, actorId: string): string {
	const explicit = asString(activity.id);
	if (explicit) return explicit;
	return `urn:afterhour:activity:${createHash('sha256')
		.update(JSON.stringify(activity) + '|' + actorId)
		.digest('hex')
		.slice(0, 32)}`;
}

export interface InboxActivityResult {
	duplicate: boolean;
	processed: boolean;
	accepted: boolean;
	type: string;
	activityId: string;
	reason?: string;
	noteId?: string;
	deliveryId?: string;
	localUserId?: string | null;
}

export async function handleInboxActivity(
	db: Db,
	input: {
		activity: unknown;
		origin: string;
		localUserId?: string | null;
		signatureKeyId?: string | null;
		deps?: FederationDeps;
	}
): Promise<InboxActivityResult> {
	const deps = input.deps ?? {};
	const now = deps.now ?? new Date();
	const raw = input.activity;
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
		throw new StatusError('Activity must be a JSON object', 400);
	}
	const activity = raw as Record<string, unknown>;
	const type = activityType(activity.type);
	const actorId = objectId(activity.actor);
	if (!actorId) throw new StatusError('Activity actor is required', 400);
	const aid = activityDigestId(activity, actorId);

	if (input.signatureKeyId) {
		const signatureActorId = input.signatureKeyId.split('#')[0];
		if (signatureActorId !== actorId) {
			const actor = await getCachedRemoteActor(db, actorId);
			if (!actor || actor.id !== signatureActorId) {
				throw new StatusError('HTTP Signature key actor does not match activity actor', 401);
			}
		}
	}

	const localScope = input.localUserId ?? null;
	const insertionId = createHash('sha256')
		.update(`${aid}|${actorId}|${localScope ?? 'shared'}`)
		.digest('hex');
	const existing = await db
		.prepare('SELECT id FROM federation_inbox_activities WHERE id = ?')
		.get<{ id: string }>(insertionId);
	if (existing) {
		return {
			duplicate: true,
			processed: true,
			accepted: true,
			type,
			activityId: aid,
			localUserId: localScope
		};
	}

	const remote = await resolveRemoteActor(db, actorId, deps);
	const receivedAt = now.toISOString();

	return await db.transaction(async (tx) => {
		const inserted = await tx
			.prepare(
				`INSERT INTO federation_inbox_activities
				 (id, activity_id, actor_id, local_user_id, type, object_id, payload, signature_key_id,
				  received_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`
			)
			.run(
				insertionId,
				aid,
				actorId,
				localScope,
				type,
				objectId(activity.object),
				JSON.stringify(activity),
				input.signatureKeyId ?? null,
				receivedAt
			);
		if (inserted.changes === 0) {
			return {
				duplicate: true,
				processed: true,
				accepted: true,
				type,
				activityId: aid,
				localUserId: localScope
			};
		}

		let accepted = true;
		let processed = true;
		let reason: string | undefined;
		let noteId: string | undefined;
		let deliveryId: string | undefined;

		if (type === 'Follow') {
			const byObject = await localUserByActorRef(tx, activity.object);
			const scoped = localScope
				? ((await tx
						.prepare('SELECT id, handle, kind FROM users WHERE id = ? AND suspended_at IS NULL')
						.get<{ id: string; handle: string; kind: string }>(localScope)) ?? null)
				: null;
			// A per-actor inbox only accepts Follows addressed to that actor.
			const target =
				localScope && byObject && byObject.id !== localScope ? null : (scoped ?? byObject);
			if (!target) {
				accepted = false;
				reason = 'follow_target_not_found';
			} else {
				await tx
					.prepare(
						`INSERT INTO federation_remote_followers
						 (local_user_id, remote_actor_id, inbox, shared_inbox, follow_activity_id, created_at, updated_at)
						 VALUES (?, ?, ?, ?, ?, ?, ?)
						 ON CONFLICT (local_user_id, remote_actor_id) DO UPDATE SET
						   inbox = EXCLUDED.inbox, shared_inbox = EXCLUDED.shared_inbox,
						   follow_activity_id = EXCLUDED.follow_activity_id, updated_at = EXCLUDED.updated_at`
					)
					.run(
						target.id,
						remote.id,
						remote.inbox,
						remote.shared_inbox,
						aid,
						receivedAt,
						receivedAt
					);
				const identity = await actorIdentity(tx, target.handle, input.origin);
				const acceptId = `${identity.actorId}/activities/accept-${createHash('sha256')
					.update(`${aid}|${target.id}`)
					.digest('hex')
					.slice(0, 24)}`;
				const accept = {
					'@context': ACTIVITYSTREAMS_CONTEXT,
					id: acceptId,
					type: 'Accept',
					actor: identity.actorId,
					object: activity,
					to: [remote.id]
				};
				const queued = await enqueueFederationDelivery(tx, {
					protocol: 'activitypub',
					activityId: acceptId,
					actorId: target.id,
					targetUrl: remote.shared_inbox ?? remote.inbox,
					payload: JSON.stringify(accept),
					now
				});
				deliveryId = queued.id;
			}
		} else if (type === 'Undo') {
			const undone = activity.object;
			const embedded =
				undone && typeof undone === 'object' ? (undone as Record<string, unknown>) : null;
			const undoneType = embedded ? activityType(embedded.type) : 'Follow';
			if (undoneType === 'Follow') {
				const followId = embedded ? objectId(embedded.id) : objectId(undone);
				const target = embedded
					? await localUserByActorRef(tx, embedded.object)
					: localScope
						? { id: localScope }
						: null;
				if (target) {
					if (followId) {
						await tx
							.prepare(
								`DELETE FROM federation_remote_followers
								 WHERE local_user_id = ? AND remote_actor_id = ? AND follow_activity_id = ?`
							)
							.run(target.id, remote.id, followId);
					} else {
						await tx
							.prepare(
								`DELETE FROM federation_remote_followers
								 WHERE local_user_id = ? AND remote_actor_id = ?`
							)
							.run(target.id, remote.id);
					}
				} else if (followId) {
					await tx
						.prepare(
							`DELETE FROM federation_remote_followers
							 WHERE remote_actor_id = ? AND follow_activity_id = ?`
						)
						.run(remote.id, followId);
				} else if (localScope) {
					await tx
						.prepare(
							'DELETE FROM federation_remote_followers WHERE local_user_id = ? AND remote_actor_id = ?'
						)
						.run(localScope, remote.id);
				}
			} else if (undoneType === 'Like' || undoneType === 'Announce') {
				// Recorded as an audited activity; no local counters to update.
			}
		} else if (type === 'Accept' || type === 'Reject') {
			const object = activity.object;
			const objectRef = objectId(object);
			const embedded =
				object && typeof object === 'object' ? (object as Record<string, unknown>) : null;
			const followActor = embedded ? await localUserByActorRef(tx, embedded.actor) : null;
			const status = type === 'Accept' ? 'accepted' : 'rejected';
			const expectedFollowId = embedded ? objectId(embedded.id) : objectRef;
			if (followActor) {
				if (expectedFollowId) {
					await tx
						.prepare(
							`UPDATE federation_remote_follows SET status = ?, updated_at = ?
							 WHERE local_user_id = ? AND remote_actor_id = ? AND follow_activity_id = ?
							   AND status = 'pending'`
						)
						.run(status, receivedAt, followActor.id, remote.id, expectedFollowId);
				} else {
					await tx
						.prepare(
							`UPDATE federation_remote_follows SET status = ?, updated_at = ?
							 WHERE local_user_id = ? AND remote_actor_id = ? AND status = 'pending'`
						)
						.run(status, receivedAt, followActor.id, remote.id);
				}
			} else if (objectRef) {
				await tx
					.prepare(
						`UPDATE federation_remote_follows SET status = ?, updated_at = ?
						 WHERE remote_actor_id = ? AND follow_activity_id = ? AND status = 'pending'`
					)
					.run(status, receivedAt, remote.id, objectRef);
			} else if (localScope) {
				await tx
					.prepare(
						`UPDATE federation_remote_follows SET status = ?, updated_at = ?
						 WHERE local_user_id = ? AND remote_actor_id = ? AND status = 'pending'`
					)
					.run(status, receivedAt, localScope, remote.id);
			}
		} else if (type === 'Create') {
			const object =
				activity.object && typeof activity.object === 'object' && !Array.isArray(activity.object)
					? (activity.object as Record<string, unknown>)
					: null;
			if (!object) {
				processed = false;
				reason = 'unsupported_create_object';
			} else {
				const objectType = activityType(object.type);
				if (['Note', 'Article', 'Page'].includes(objectType)) {
					const noteIdValue = objectId(object) ?? `urn:afterhour:note:${insertionId}`;
					const content = contentFromNote(object);
					if (!isPublicAudience(object)) {
						processed = false;
						reason = 'non_public_audience';
					} else if (!content) {
						processed = false;
						reason = 'empty_note_content';
					} else {
						let localUser = localScope;
						if (!localUser) {
							const target = await localUserByInReplyTo(tx, object.inReplyTo);
							localUser = target?.id ?? null;
						}
						await tx
							.prepare(
								`INSERT INTO federation_remote_notes
								 (id, actor_id, local_user_id, in_reply_to, content, published, url, raw, received_at)
								 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`
							)
							.run(
								noteIdValue,
								remote.id,
								localUser,
								objectId(object.inReplyTo),
								content,
								asString(object.published),
								asString(object.url),
								JSON.stringify(object),
								receivedAt
							);
						noteId = noteIdValue;
					}
				} else {
					processed = false;
					reason = 'unsupported_create_object';
				}
			}
		} else if (type === 'Delete') {
			const objectRef = objectId(activity.object);
			if (objectRef) {
				await tx
					.prepare('DELETE FROM federation_remote_notes WHERE id = ? AND actor_id = ?')
					.run(objectRef, remote.id);
			}
		} else if (type === 'Update') {
			if (activity.object && typeof activity.object === 'object') {
				const doc = activity.object as Record<string, unknown>;
				if (asString(doc.id) === remote.id) {
					try {
						const parsed = parseRemoteActorDocument(doc, remote.id);
						await assertSafeRemoteDestination(parsed.inbox, deps.allowPrivateHosts);
						if (parsed.shared_inbox) {
							await assertSafeRemoteDestination(parsed.shared_inbox, deps.allowPrivateHosts);
						}
						await upsertRemoteActor(tx, parsed, now);
					} catch {
						processed = false;
						reason = 'invalid_actor_update';
					}
				}
			}
		} else if (!['Like', 'Announce', 'Block'].includes(type)) {
			processed = false;
			reason = 'unsupported_activity_type';
		}

		await tx
			.prepare('UPDATE federation_inbox_activities SET processed_at = ? WHERE id = ?')
			.run(processed ? receivedAt : null, insertionId);

		return {
			duplicate: false,
			processed,
			accepted: accepted && processed,
			type,
			activityId: aid,
			...(reason ? { reason } : {}),
			...(noteId ? { noteId } : {}),
			...(deliveryId ? { deliveryId } : {}),
			localUserId: localScope
		};
	});
}

export async function serializeCreateActivity(
	db: Db,
	post: PostView,
	origin?: string,
	linkedOverride?: ReadonlySet<string>
): Promise<Record<string, unknown>> {
	const baseOrigin = (origin || federationConfig().afterhourOrigin).replace(/\/+$/, '');
	const linked = linkedOverride ?? (await linkedHandles(db, [post.handle]));
	const actorId = (await actorIdentity(db, post.handle, baseOrigin)).actorId;
	const note = serializePostNote(post, { origin: baseOrigin, linked });
	return {
		'@context': ACTIVITYSTREAMS_CONTEXT,
		id: `${baseOrigin}/api/v1/federation/activities/create-${encodeURIComponent(post.id)}`,
		type: 'Create',
		actor: actorId,
		published: post.created_at,
		to: [ACTIVITY_PUBLIC],
		cc: [`${actorId}/followers`],
		object: note
	};
}

export async function listRemoteFollowers(
	db: Db,
	localUserId: string,
	limit = 100
): Promise<RemoteActorRow[]> {
	return (
		(await db
			.prepare(
				`SELECT a.id, a.inbox, a.shared_inbox, a.preferred_username, a.name, a.domain,
				        a.public_key_id, a.public_key_pem, a.fetched_at, a.created_at
				 FROM federation_remote_followers f
				 JOIN federation_remote_actors a ON a.id = f.remote_actor_id
				 WHERE f.local_user_id = ? ORDER BY f.created_at DESC LIMIT ?`
			)
			.all<RemoteActorRow>(localUserId, Math.min(Math.max(Math.trunc(limit), 1), 100))) ?? []
	);
}

export async function listRemoteFollowing(
	db: Db,
	localUserId: string,
	limit = 100
): Promise<(RemoteActorRow & { follow_status: string })[]> {
	return (await db
		.prepare(
			`SELECT a.id, a.inbox, a.shared_inbox, a.preferred_username, a.name, a.domain,
			        a.public_key_id, a.public_key_pem, a.fetched_at, a.created_at, f.status AS follow_status
			 FROM federation_remote_follows f
			 JOIN federation_remote_actors a ON a.id = f.remote_actor_id
			 WHERE f.local_user_id = ? AND f.status IN ('pending', 'accepted')
			 ORDER BY f.created_at DESC LIMIT ?`
		)
		.all<RemoteActorRow & { follow_status: string }>(
			localUserId,
			Math.min(Math.max(Math.trunc(limit), 1), 100)
		)) as (RemoteActorRow & { follow_status: string })[];
}

export async function mergeRemoteFollowersIntoCollection(
	db: Db,
	localUserId: string,
	base: Record<string, unknown>,
	kind: 'followers' | 'following',
	hasCursor: boolean
): Promise<Record<string, unknown>> {
	if (hasCursor) return base;
	const remote =
		kind === 'followers'
			? await listRemoteFollowers(db, localUserId)
			: await listRemoteFollowing(db, localUserId);
	if (!remote.length) return base;
	const existing = Array.isArray(base.orderedItems)
		? (base.orderedItems as Record<string, unknown>[])
		: [];
	const remoteIds = new Set(remote.map((actor) => actor.id));
	const merged = [
		...existing.filter((item) => !remoteIds.has(String(item.id ?? ''))),
		...remote.map((actor) => remoteActorItem(actor))
	];
	return {
		...base,
		totalItems: Number(base.totalItems ?? existing.length) + remote.length,
		orderedItems: merged
	};
}

function remoteActorItem(actor: RemoteActorRow): Record<string, unknown> {
	return {
		type: 'Person',
		id: actor.id,
		preferredUsername: actor.preferred_username ?? undefined,
		name: actor.name ?? actor.preferred_username ?? undefined,
		url: actor.id
	};
}

export async function followRemoteActor(
	db: Db,
	localUserId: string,
	remoteActorUrl: string,
	deps: FederationDeps = {}
): Promise<{
	followActivityId: string;
	remote: RemoteActorRow;
	status: string;
	deliveryId: string;
}> {
	const local = await db
		.prepare('SELECT id, handle, kind FROM users WHERE id = ? AND suspended_at IS NULL')
		.get<{ id: string; handle: string; kind: string }>(localUserId);
	if (!local) throw new StatusError('Profile not found', 404);
	const remote = await resolveRemoteActor(db, remoteActorUrl, deps);
	const origin = federationConfig().afterhourOrigin;
	const identity = await actorIdentity(db, local.handle, origin);
	if (identity.actorId === remote.id) {
		throw new StatusError('Cannot follow your own actor', 400);
	}
	const now = deps.now ?? new Date();
	const existing = await db
		.prepare(
			`SELECT follow_activity_id, status FROM federation_remote_follows
			 WHERE local_user_id = ? AND remote_actor_id = ?`
		)
		.get<{ follow_activity_id: string | null; status: string }>(localUserId, remote.id);
	const reusableFollowId =
		existing && ['pending', 'accepted'].includes(existing.status) && existing.follow_activity_id
			? existing.follow_activity_id
			: null;
	// A new follow attempt after cancel/reject needs a new activity id so the queue
	// does not deduplicate it against the earlier Follow/Undo pair.
	const followActivityId =
		reusableFollowId ??
		`${identity.actorId}/activities/follow-${createHash('sha256')
			.update(`${localUserId}|${remote.id}|${randomUUID()}`)
			.digest('hex')
			.slice(0, 24)}`;
	const follow = {
		'@context': ACTIVITYSTREAMS_CONTEXT,
		id: followActivityId,
		type: 'Follow',
		actor: identity.actorId,
		object: remote.id,
		to: [remote.id]
	};
	const queued = await enqueueFederationDelivery(db, {
		protocol: 'activitypub',
		activityId: followActivityId,
		actorId: localUserId,
		targetUrl: remote.shared_inbox ?? remote.inbox,
		payload: JSON.stringify(follow),
		now
	});
	const at = now.toISOString();
	await db
		.prepare(
			`INSERT INTO federation_remote_follows
			 (local_user_id, remote_actor_id, inbox, shared_inbox, status, follow_activity_id,
			  created_at, updated_at)
			 VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)
			 ON CONFLICT (local_user_id, remote_actor_id) DO UPDATE SET
			   inbox = EXCLUDED.inbox, shared_inbox = EXCLUDED.shared_inbox,
			   follow_activity_id = EXCLUDED.follow_activity_id,
			   status = CASE WHEN federation_remote_follows.status = 'accepted' THEN 'accepted' ELSE 'pending' END,
			   updated_at = EXCLUDED.updated_at`
		)
		.run(localUserId, remote.id, remote.inbox, remote.shared_inbox, followActivityId, at, at);
	return {
		followActivityId,
		remote,
		status: existing?.status === 'accepted' ? 'accepted' : 'pending',
		deliveryId: queued.id
	};
}

export async function unfollowRemoteActor(
	db: Db,
	localUserId: string,
	remoteActorUrl: string,
	deps: FederationDeps = {}
): Promise<{ unfollowed: boolean; deliveryId: string | null }> {
	const local = await db
		.prepare('SELECT id, handle FROM users WHERE id = ? AND suspended_at IS NULL')
		.get<{ id: string; handle: string }>(localUserId);
	if (!local) throw new StatusError('Profile not found', 404);
	const remote = await getCachedRemoteActor(db, remoteActorUrl);
	const existing = await db
		.prepare(
			`SELECT follow_activity_id, status FROM federation_remote_follows
			 WHERE local_user_id = ? AND remote_actor_id = ?`
		)
		.get<{ follow_activity_id: string | null; status: string }>(localUserId, remoteActorUrl);
	if (!remote || !existing) return { unfollowed: false, deliveryId: null };
	const now = deps.now ?? new Date();
	const identity = await actorIdentity(db, local.handle, federationConfig().afterhourOrigin);
	const followActivity = {
		'@context': ACTIVITYSTREAMS_CONTEXT,
		id: existing.follow_activity_id ?? `${identity.actorId}/activities/follow`,
		type: 'Follow',
		actor: identity.actorId,
		object: remote.id
	};
	const undo = {
		'@context': ACTIVITYSTREAMS_CONTEXT,
		id: `${identity.actorId}/activities/undo-${createHash('sha256')
			.update(`${localUserId}|${remote.id}|${now.getTime()}`)
			.digest('hex')
			.slice(0, 24)}`,
		type: 'Undo',
		actor: identity.actorId,
		object: followActivity,
		to: [remote.id]
	};
	const queued = await enqueueFederationDelivery(db, {
		protocol: 'activitypub',
		activityId: undo.id,
		actorId: localUserId,
		targetUrl: remote.shared_inbox ?? remote.inbox,
		payload: JSON.stringify(undo),
		now
	});
	await db
		.prepare(
			`UPDATE federation_remote_follows SET status = 'cancelled', updated_at = ?
			 WHERE local_user_id = ? AND remote_actor_id = ?`
		)
		.run(now.toISOString(), localUserId, remote.id);
	return { unfollowed: true, deliveryId: queued.id };
}

/** Sign an ActivityPub POST body and produce request headers (used by delivery and tests). */
export async function signedActivityHeaders(
	db: Db,
	input: {
		actorUserId: string;
		method?: string;
		url: string;
		body: string;
		now?: Date;
		contentType?: string;
	}
): Promise<Record<string, string>> {
	const user = await db
		.prepare('SELECT id, handle FROM users WHERE id = ? AND suspended_at IS NULL')
		.get<{ id: string; handle: string }>(input.actorUserId);
	if (!user) throw new StatusError('Actor not found', 404);
	const key = await getOrCreateActorKey(db, user.id, input.now);
	const identity = await actorIdentity(db, user.handle, federationConfig().afterhourOrigin);
	return buildHttpSignatureHeaders({
		method: input.method ?? 'POST',
		url: input.url,
		body: input.body,
		key: { keyId: identity.keyId, privateKeyPem: key.private_key_pem },
		contentType: input.contentType,
		extraHeaders: { accept: 'application/activity+json' },
		now: input.now
	});
}
