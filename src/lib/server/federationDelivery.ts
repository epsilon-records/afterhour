import type { Db } from './db';
import { getDb } from './db';
import { federationConfig, getPublicPost } from './federation';
import {
	actorIdentity,
	assertSafeRemoteDestination,
	signedActivityHeaders,
	serializeCreateActivity,
	type FetchLike
} from './activitypub';
import { crossPostPublicPost, getAtProtoConfig } from './atproto';
import {
	enqueueFederationDelivery,
	FEDERATION_MAX_DELIVERY_ATTEMPTS,
	type FederationProtocol
} from './federationQueue';

export interface OutboxRow {
	id: string;
	protocol: FederationProtocol;
	activity_id: string | null;
	actor_id: string | null;
	target_url: string;
	payload: string | null;
	status: 'pending' | 'delivered' | 'failed';
	attempts: number;
	last_error: string | null;
	next_attempt_at: string;
	created_at: string;
	delivered_at: string | null;
	result_uri: string | null;
	result_cid: string | null;
}

/**
 * Enqueue durable outbound federation work for a newly created public post:
 * - ActivityPub Create activity to each remote follower's inbox/shared inbox;
 * - AT Protocol (Bluesky) record creation when the configured cross-post account is enabled.
 * No network calls happen here; a background worker or explicit process call delivers the queue.
 */
export async function onPostCreated(db: Db, postId: string): Promise<{ queued: number }> {
	const post = await getPublicPost(db, postId);
	if (!post || post.visibility !== 'public') return { queued: 0 };
	if (post.veil && !post.veil_revealed) return { queued: 0 };
	let queued = 0;
	const origin = federationConfig().afterhourOrigin;
	const followers = (await db
		.prepare(
			`SELECT a.id, a.inbox, a.shared_inbox
			 FROM federation_remote_followers f
			 JOIN federation_remote_actors a ON a.id = f.remote_actor_id
			 WHERE f.local_user_id = ?`
		)
		.all<{ id: string; inbox: string; shared_inbox: string | null }>(post.author_id!)) as {
		id: string;
		inbox: string;
		shared_inbox: string | null;
	}[];
	if (followers.length) {
		const create = await serializeCreateActivity(db, post, origin);
		const targets = new Set(followers.map((f) => f.shared_inbox || f.inbox));
		for (const targetUrl of targets) {
			const result = await enqueueFederationDelivery(db, {
				protocol: 'activitypub',
				activityId: String(create.id),
				actorId: post.author_id,
				targetUrl,
				payload: JSON.stringify(create)
			});
			if (result.queued) queued++;
		}
	}
	const atConfig = getAtProtoConfig();
	if (atConfig.enabled) {
		const result = await enqueueFederationDelivery(db, {
			protocol: 'atproto',
			activityId: `post:${post.id}`,
			actorId: post.author_id,
			targetUrl: `${atConfig.pdsUrl}|${atConfig.identifier}`,
			payload: JSON.stringify({ post_id: post.id })
		});
		if (result.queued) queued++;
	}
	return { queued };
}

/** Enqueue ActivityPub Delete activities if a federated public post is hidden by moderation. */
export async function onPostHidden(db: Db, postId: string): Promise<{ queued: number }> {
	const row = await db
		.prepare(
			`SELECT p.id, p.author_id, p.visibility, p.veil_enabled, u.handle, u.suspended_at
			 FROM posts p JOIN users u ON u.id = p.author_id WHERE p.id = ?`
		)
		.get<{
			id: string;
			author_id: string;
			visibility: string;
			veil_enabled: boolean;
			handle: string;
			suspended_at: string | null;
		}>(postId);
	if (!row || row.visibility !== 'public') return { queued: 0 };
	const origin = federationConfig().afterhourOrigin;
	const identity = await actorIdentity(db, row.handle, origin);
	const deleteActivity = {
		'@context': 'https://www.w3.org/ns/activitystreams',
		id: `${identity.actorId}/activities/delete-${encodeURIComponent(postId)}`,
		type: 'Delete',
		actor: identity.actorId,
		object: `${origin}/api/v1/federation/posts/${encodeURIComponent(postId)}`,
		to: ['https://www.w3.org/ns/activitystreams#Public']
	};
	const followers = (await db
		.prepare(
			`SELECT a.inbox, a.shared_inbox FROM federation_remote_followers f
			 JOIN federation_remote_actors a ON a.id = f.remote_actor_id
			 WHERE f.local_user_id = ?`
		)
		.all<{ inbox: string; shared_inbox: string | null }>(row.author_id)) as {
		inbox: string;
		shared_inbox: string | null;
	}[];
	let queued = 0;
	for (const targetUrl of new Set(followers.map((f) => f.shared_inbox || f.inbox))) {
		const result = await enqueueFederationDelivery(db, {
			protocol: 'activitypub',
			activityId: deleteActivity.id,
			actorId: row.author_id,
			targetUrl,
			payload: JSON.stringify(deleteActivity)
		});
		if (result.queued) queued++;
	}
	return { queued };
}

export interface ProcessOutboxOptions {
	limit?: number;
	now?: Date;
	fetch?: FetchLike;
	env?: NodeJS.ProcessEnv;
	maxAttempts?: number;
}

export interface ProcessOutboxResult {
	processed: number;
	delivered: number;
	failed: number;
}

async function markDelivered(
	db: Db,
	id: string,
	nowIso: string,
	result: { uri?: string | null; cid?: string | null; note?: string | null }
): Promise<void> {
	await db
		.prepare(
			`UPDATE federation_deliveries
			 SET status = 'delivered', delivered_at = ?, last_error = ?, result_uri = ?, result_cid = ?
			 WHERE id = ?`
		)
		.run(nowIso, result.note ?? null, result.uri ?? null, result.cid ?? null, id);
}

async function markFailed(db: Db, row: OutboxRow, now: Date, message: string): Promise<void> {
	const attempts = Number(row.attempts) + 1;
	const backoffMs = Math.min(60_000 * 2 ** (attempts - 1), 60 * 60 * 1000);
	const next = new Date(now.getTime() + backoffMs).toISOString();
	await db
		.prepare(
			`UPDATE federation_deliveries
			 SET status = ?, attempts = ?, last_error = ?, next_attempt_at = ?
			 WHERE id = ?`
		)
		.run('failed', attempts, message.slice(0, 1000), next, row.id);
}

/** Deliver due ActivityPub and AT Protocol queue items. Safe to call from tests with injected fetch. */
export async function processFederationOutbox(
	db: Db,
	opts: ProcessOutboxOptions = {}
): Promise<ProcessOutboxResult> {
	const now = opts.now ?? new Date();
	const nowIso = now.toISOString();
	const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 20), 1), 100);
	const maxAttempts = opts.maxAttempts ?? FEDERATION_MAX_DELIVERY_ATTEMPTS;
	const fetchImpl = opts.fetch ?? globalThis.fetch;
	const rows = (await db
		.prepare(
			`SELECT id, protocol, activity_id, actor_id, target_url, payload, status, attempts,
			        last_error, next_attempt_at, created_at, delivered_at, result_uri, result_cid
			 FROM federation_deliveries
			 WHERE status IN ('pending', 'failed') AND attempts < ? AND next_attempt_at <= ?
			 ORDER BY created_at ASC, id ASC LIMIT ?`
		)
		.all<OutboxRow>(maxAttempts, nowIso, limit)) as OutboxRow[];

	let processed = 0;
	let delivered = 0;
	let failed = 0;
	for (const row of rows) {
		processed++;
		try {
			if (row.protocol === 'activitypub') {
				if (!row.payload) throw new Error('Missing ActivityPub payload');
				if (!row.actor_id) throw new Error('Missing local actor for delivery');
				await assertSafeRemoteDestination(row.target_url, false);
				const headers = await signedActivityHeaders(db, {
					actorUserId: row.actor_id,
					method: 'POST',
					url: row.target_url,
					body: row.payload,
					now
				});
				const res = await fetchImpl(row.target_url, {
					method: 'POST',
					headers,
					body: row.payload,
					redirect: 'error',
					signal: AbortSignal.timeout(10_000)
				});
				if (!res.ok) {
					await res.body?.cancel().catch(() => undefined);
					throw new Error(`Remote inbox returned HTTP ${res.status}`);
				}
				await res.body?.cancel().catch(() => undefined);
				await markDelivered(db, row.id, nowIso, {});
				delivered++;
			} else if (row.protocol === 'atproto') {
				let postId = row.activity_id?.startsWith('post:')
					? row.activity_id.slice('post:'.length)
					: null;
				if (!postId && row.payload) {
					try {
						const parsed = JSON.parse(row.payload) as { post_id?: unknown };
						if (typeof parsed.post_id === 'string') postId = parsed.post_id;
					} catch {
						// Fall through to missing post id error.
					}
				}
				if (!postId) throw new Error('Missing AT Protocol post id');
				const result = await crossPostPublicPost(db, postId, {
					env: opts.env,
					fetch: fetchImpl
				});
				if (result.posted) {
					await markDelivered(db, row.id, nowIso, {
						uri: result.uri,
						cid: result.cid
					});
					delivered++;
				} else if (result.enabled && result.skipped) {
					// Non-public/removed content is no longer eligible; close the job without posting.
					await markDelivered(db, row.id, nowIso, { note: `skipped: ${result.reason}` });
					delivered++;
				} else {
					throw new Error(result.reason || 'AT Protocol post skipped');
				}
			} else {
				throw new Error(`Unsupported federation protocol: ${String(row.protocol)}`);
			}
		} catch (err) {
			failed++;
			await markFailed(
				db,
				row,
				now,
				err instanceof Error ? err.message : 'Federation delivery failed'
			);
		}
	}
	return { processed, delivered, failed };
}

let workerStarted = false;

/** Background delivery loop for the production server. Unref'd and disabled only by env flag. */
export function startFederationOutboxWorker(): void {
	if (workerStarted) return;
	if (process.env.VITEST) return;
	if ((process.env.AFTERHOUR_FEDERATION_OUTBOX ?? '').trim().toLowerCase() === 'false') return;
	workerStarted = true;
	const rawInterval = Number(process.env.AFTERHOUR_FEDERATION_OUTBOX_INTERVAL_SECONDS ?? 60);
	const intervalMs =
		(Number.isFinite(rawInterval) ? Math.min(Math.max(rawInterval, 5), 3600) : 60) * 1000;
	let running = false;
	const run = async () => {
		if (running) return;
		running = true;
		try {
			await processFederationOutbox(await getDb());
		} catch (err) {
			console.error(
				'[federation] outbox pass failed:',
				err instanceof Error ? err.message : 'unknown error'
			);
		} finally {
			running = false;
		}
	};
	const timer = setInterval(run, intervalMs);
	timer.unref();
	const initial = setTimeout(run, Math.min(intervalMs, 5000));
	initial.unref();
}
