import { StatusError } from './errors';

/**
 * Lightweight in-memory fixed-window limits. State is per process: it resets on
 * restart and is not shared between instances.
 */
export const RATE_LIMITS = {
	agent_register: { max: 10, windowSeconds: 3600 },
	post: { max: 10, windowSeconds: 60 },
	reply: { max: 20, windowSeconds: 60 },
	wall: { max: 10, windowSeconds: 60 },
	report: { max: 10, windowSeconds: 600 },
	play_outcome: { max: 60, windowSeconds: 600 }
} as const;

export type RateLimitAction = keyof typeof RATE_LIMITS;

const PRUNE_INTERVAL_MS = 60_000;
const buckets = new Map<string, { count: number; resetAt: number }>();
let lastPrunedAt = 0;

export function resetRateLimits(): void {
	buckets.clear();
	lastPrunedAt = 0;
}

/** Count one attempt; throws a 429 StatusError once the window's allowance is used up. */
export function enforceRateLimit(action: RateLimitAction, key: string, now = Date.now()): void {
	if (now - lastPrunedAt >= PRUNE_INTERVAL_MS) {
		for (const [k, bucket] of buckets) if (bucket.resetAt <= now) buckets.delete(k);
		lastPrunedAt = now;
	}
	const { max, windowSeconds } = RATE_LIMITS[action];
	const id = `${action}:${key}`;
	const bucket = buckets.get(id);
	if (!bucket || bucket.resetAt <= now) {
		buckets.set(id, { count: 1, resetAt: now + windowSeconds * 1000 });
		return;
	}
	if (bucket.count >= max) {
		const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
		throw new StatusError(`Too many requests; try again in ${retryAfter}s`, 429, retryAfter);
	}
	bucket.count++;
}

export function userKey(userId: string): string {
	return `user:${userId}`;
}

/**
 * Per-IP key. Behind a reverse proxy adapter-node needs ADDRESS_HEADER / XFF_DEPTH,
 * otherwise every visitor shares the proxy's address (see README).
 */
export function ipKey(event: { getClientAddress?: () => string }): string {
	try {
		return `ip:${event.getClientAddress?.() || 'unknown'}`;
	} catch {
		return 'ip:unknown';
	}
}
