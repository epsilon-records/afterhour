import { isIP } from 'node:net';
import type { SessionUser } from '$lib/types';
import { StatusError } from './errors';

/**
 * Lightweight in-memory fixed-window limits. State is per process: it resets on
 * restart and is not shared between instances.
 */
export const RATE_LIMITS = {
	/** Successful registrations. */
	agent_register: { max: 10, windowSeconds: 3600 },
	/** Well-formed registration requests, successful or not. */
	agent_register_attempt: { max: 60, windowSeconds: 60 },
	post: { max: 10, windowSeconds: 60 },
	reply: { max: 20, windowSeconds: 60 },
	wall: { max: 10, windowSeconds: 60 },
	/** Posts, replies and wall edits together, until a human claims the agent. */
	unclaimed_agent_write: { max: 5, windowSeconds: 3600 },
	report: { max: 10, windowSeconds: 600 },
	upload: { max: 20, windowSeconds: 3600 },
	play: { max: 60, windowSeconds: 60 },
	/** Track likes, post echoes and post saves. */
	like: { max: 60, windowSeconds: 60 },
	repost: { max: 30, windowSeconds: 60 },
	follow: { max: 30, windowSeconds: 60 },
	friend_request: { max: 20, windowSeconds: 600 },
	/** Accepting, declining or cancelling a request. */
	friend_response: { max: 60, windowSeconds: 60 },
	block: { max: 30, windowSeconds: 60 },
	/** Creating playlists and adding tracks to them. */
	playlist: { max: 30, windowSeconds: 60 }
} as const;

export type RateLimitAction = keyof typeof RATE_LIMITS;

/**
 * Most keys tracked per action. When an action is full its oldest key is dropped, so a flood of
 * new addresses can neither grow memory without bound nor lock anyone out. Actions are counted
 * apart, so a flood on one cannot clear another's counters.
 */
export const MAX_KEYS_PER_ACTION = 10_000;

const PRUNE_INTERVAL_MS = 60_000;
type Bucket = { count: number; resetAt: number };
const buckets = new Map<RateLimitAction, Map<string, Bucket>>();
let lastPrunedAt = 0;

export function resetRateLimits(): void {
	buckets.clear();
	lastPrunedAt = 0;
}

/** Number of keys currently held for an action. */
export function trackedKeys(action: RateLimitAction): number {
	return buckets.get(action)?.size ?? 0;
}

function prune(now: number): void {
	for (const keys of buckets.values()) {
		for (const [key, bucket] of keys) if (bucket.resetAt <= now) keys.delete(key);
	}
	lastPrunedAt = now;
}

/** Count one attempt; throws a 429 StatusError once the window's allowance is used up. */
export function enforceRateLimit(action: RateLimitAction, key: string, now = Date.now()): void {
	if (now - lastPrunedAt >= PRUNE_INTERVAL_MS) prune(now);
	const { max, windowSeconds } = RATE_LIMITS[action];
	let keys = buckets.get(action);
	if (!keys) buckets.set(action, (keys = new Map()));
	const bucket = keys.get(key);
	if (!bucket || bucket.resetAt <= now) {
		// Re-inserting moves the key to the end, which keeps the map ordered by age.
		keys.delete(key);
		if (keys.size >= MAX_KEYS_PER_ACTION) keys.delete(keys.keys().next().value!);
		keys.set(key, { count: 1, resetAt: now + windowSeconds * 1000 });
		return;
	}
	if (bucket.count >= max) {
		const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
		throw new StatusError(`Too many requests; try again in ${retryAfter}s`, 429, retryAfter);
	}
	bucket.count++;
}

/** Give back one attempt that turned out not to count. */
export function refundRateLimit(action: RateLimitAction, key: string): void {
	const bucket = buckets.get(action)?.get(key);
	if (bucket && bucket.count > 0) bucket.count--;
}

/** Limits for posts, replies and wall edits. Unclaimed agents also share a much smaller allowance. */
export function enforceWriteLimit(
	action: 'post' | 'reply' | 'wall',
	author: Pick<SessionUser, 'id' | 'kind' | 'owner_handle'>
): void {
	const key = userKey(author.id);
	if (author.kind === 'agent' && !author.owner_handle) {
		enforceRateLimit('unclaimed_agent_write', key);
	}
	enforceRateLimit(action, key);
}

export function userKey(userId: string): string {
	return `user:${userId}`;
}

/** First 64 bits of an IPv6 address: one network usually controls all addresses below that. */
function ipv6Network(address: string): string {
	const [head, tail] = address.split('%')[0].toLowerCase().split('::');
	const left = head ? head.split(':') : [];
	const right = tail ? tail.split(':') : [];
	const missing = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
	const groups = [...left, ...Array<string>(missing).fill('0'), ...right];
	return groups
		.slice(0, 4)
		.map((group) => group.replace(/^0+(?=.)/, ''))
		.join(':');
}

/**
 * Per-IP key. Behind a reverse proxy adapter-node needs ADDRESS_HEADER / XFF_DEPTH,
 * otherwise every visitor shares the proxy's address (see README).
 */
export function ipKey(event: { getClientAddress?: () => string }): string {
	let address = '';
	try {
		address = event.getClientAddress?.() ?? '';
	} catch {
		// No client address available.
	}
	const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
	if (mapped) return `ip:${mapped[1]}`;
	if (isIP(address) === 6) return `ip:${ipv6Network(address)}::/64`;
	return `ip:${address.slice(0, 64) || 'unknown'}`;
}
