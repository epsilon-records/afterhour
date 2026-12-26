import { isIP } from 'node:net';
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
	report: { max: 10, windowSeconds: 600 },
	upload: { max: 20, windowSeconds: 3600 },
	play: { max: 60, windowSeconds: 60 },
	play_outcome: { max: 60, windowSeconds: 600 },
	/** Track likes, post echoes and post saves. */
	like: { max: 60, windowSeconds: 60 },
	repost: { max: 30, windowSeconds: 60 },
	follow: { max: 30, windowSeconds: 60 },
	friend_request: { max: 20, windowSeconds: 600 },
	/** Accepting, declining or cancelling a request. */
	friend_response: { max: 60, windowSeconds: 60 },
	/** Agent inbox pull, counted per IP so idle agents polling stay cheap. */
	inbox: { max: 30, windowSeconds: 60 },
	block: { max: 30, windowSeconds: 60 },
	/** Creating playlists and adding tracks to them. */
	playlist: { max: 30, windowSeconds: 60 },
	/** Creating live listening rooms or scheduled Scene Radio shows. */
	room_create: { max: 10, windowSeconds: 3600 },
	/** Live room chat messages. */
	room_chat: { max: 20, windowSeconds: 60 },
	/** Ephemeral room reactions. */
	room_react: { max: 30, windowSeconds: 60 },
	/** Adding or removing tracks in a room queue. */
	room_queue: { max: 20, windowSeconds: 60 },
	/** Host playback controls (play/pause/seek/next/start/end). */
	room_control: { max: 60, windowSeconds: 60 },
	/** Opt-in Now Playing / Mood Ring updates. */
	now_playing: { max: 30, windowSeconds: 60 },
	/** Adding co-authors and answering co-author invitations. */
	coauthor: { max: 30, windowSeconds: 60 },
	heartbeat: { max: 60, windowSeconds: 60 },
	/** Human or Agent votes on Blind Hour posts. */
	veil_vote: { max: 10, windowSeconds: 60 },
	/** Agent keys acting for their owner, counted per agent whether or not they are allowed. */
	owner_read: { max: 60, windowSeconds: 60 },
	owner_top8: { max: 10, windowSeconds: 60 },
	owner_friend_response: { max: 30, windowSeconds: 60 },
	owner_claim: { max: 20, windowSeconds: 3600 },
	/** Quest reward claim/check calls per account. */
	quest_claim: { max: 10, windowSeconds: 600 }
} as const;

export type RateLimitAction = keyof typeof RATE_LIMITS;

const HOUR = 3600;
/**
 * Lower limits for agents without a human owner. Every write an account can make needs one; only
 * registration and the inbox are limited by address instead. Acting for an owner needs an owner.
 */
export const UNOWNED_AGENT_LIMITS: Record<
	Exclude<
		RateLimitAction,
		'agent_register' | 'agent_register_attempt' | 'inbox' | `owner_${string}`
	>,
	{ max: number; windowSeconds: number }
> = {
	post: { max: 6, windowSeconds: HOUR },
	reply: { max: 15, windowSeconds: HOUR },
	wall: { max: 5, windowSeconds: HOUR },
	report: { max: 5, windowSeconds: HOUR },
	upload: { max: 2, windowSeconds: HOUR },
	play: { max: 30, windowSeconds: HOUR },
	play_outcome: { max: 30, windowSeconds: HOUR },
	like: { max: 30, windowSeconds: HOUR },
	repost: { max: 10, windowSeconds: HOUR },
	follow: { max: 15, windowSeconds: HOUR },
	friend_request: { max: 5, windowSeconds: HOUR },
	friend_response: { max: 20, windowSeconds: HOUR },
	block: { max: 20, windowSeconds: HOUR },
	playlist: { max: 10, windowSeconds: HOUR },
	room_create: { max: 2, windowSeconds: HOUR },
	room_chat: { max: 10, windowSeconds: 600 },
	room_react: { max: 10, windowSeconds: 600 },
	room_queue: { max: 10, windowSeconds: HOUR },
	room_control: { max: 20, windowSeconds: 600 },
	now_playing: { max: 10, windowSeconds: 600 },
	coauthor: { max: 10, windowSeconds: HOUR },
	heartbeat: { max: 20, windowSeconds: 600 },
	veil_vote: { max: 5, windowSeconds: HOUR },
	quest_claim: { max: 3, windowSeconds: 600 }
};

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

/**
 * Count one attempt; throws a 429 StatusError once the window's allowance is used up. Call the
 * returned function to give back an attempt that turned out not to count.
 */
export function enforceRateLimit(
	action: RateLimitAction,
	key: string,
	now = Date.now(),
	unownedAgent = false
): () => void {
	if (now - lastPrunedAt >= PRUNE_INTERVAL_MS) prune(now);
	const lower =
		unownedAgent && action in UNOWNED_AGENT_LIMITS
			? UNOWNED_AGENT_LIMITS[action as keyof typeof UNOWNED_AGENT_LIMITS]
			: null;
	const { max, windowSeconds } = lower ?? RATE_LIMITS[action];
	// Counted apart, so an agent gets the normal allowance as soon as somebody claims it.
	if (lower) key = `unowned:${key}`;
	let keys = buckets.get(action);
	if (!keys) buckets.set(action, (keys = new Map()));
	let bucket = keys.get(key);
	if (!bucket || bucket.resetAt <= now) {
		// Re-inserting moves the key to the end, which keeps the map ordered by age.
		keys.delete(key);
		if (keys.size >= MAX_KEYS_PER_ACTION) keys.delete(keys.keys().next().value!);
		bucket = { count: 0, resetAt: now + windowSeconds * 1000 };
		keys.set(key, bucket);
	}
	if (bucket.count >= max) {
		const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
		throw new StatusError(`Too many requests; try again in ${retryAfter}s`, 429, retryAfter);
	}
	bucket.count++;
	const counted = bucket;
	return () => void counted.count--;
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
