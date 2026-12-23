import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Db } from './db';
import { sanitizeAvatarUrl } from '$lib/avatar';

export const SVIX_TOLERANCE_SECONDS = 300;
export const CLERK_WEBHOOK_SECRET_ENV = 'AFTERHOUR_CLERK_WEBHOOK_SECRET';

interface SvixInput {
	id: string | null;
	timestamp: string | null;
	signature: string | null;
	payload: string;
	secret: string;
	nowSeconds?: number;
}

function decodeSecret(secret: string): Buffer | null {
	const raw = secret.startsWith('whsec_') ? secret.slice('whsec_'.length) : secret;
	if (!raw) return null;
	const decoded = Buffer.from(raw, 'base64');
	return decoded.length ? decoded : null;
}

/** Verify Svix webhook headers using HMAC-SHA256 and replay tolerance. */
export function verifySvixSignature(input: SvixInput): boolean {
	const { id, timestamp, signature, payload, secret } = input;
	if (!id || !timestamp || !signature) return false;
	if (!/^\d+$/.test(timestamp)) return false;
	const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
	const ts = Number(timestamp);
	if (!Number.isFinite(ts) || Math.abs(now - ts) > SVIX_TOLERANCE_SECONDS) return false;
	const key = decodeSecret(secret.trim());
	if (!key) return false;
	const expected = createHmac('sha256', key).update(`${id}.${timestamp}.${payload}`).digest();
	for (const part of signature.split(/\s+/)) {
		const [version, encoded] = part.split(',', 2);
		if (version !== 'v1' || !encoded) continue;
		let candidate: Buffer;
		try {
			candidate = Buffer.from(encoded, 'base64');
		} catch {
			continue;
		}
		if (candidate.length === expected.length && timingSafeEqual(candidate, expected)) return true;
	}
	return false;
}

export interface ClerkUserWebhookData {
	id?: unknown;
	image_url?: unknown;
	first_name?: unknown;
	last_name?: unknown;
	username?: unknown;
}

function webhookDisplayName(data: ClerkUserWebhookData): string | null {
	const first = typeof data.first_name === 'string' ? data.first_name.trim() : '';
	const last = typeof data.last_name === 'string' ? data.last_name.trim() : '';
	const full = [first, last].filter(Boolean).join(' ').trim();
	if (full) return full.slice(0, 50);
	const username = typeof data.username === 'string' ? data.username.trim() : '';
	return username ? username.slice(0, 50) : null;
}

/**
 * Sync Clerk user profile fields to an existing linked human account.
 * Idempotent: repeated events with the same payload are a no-op.
 */
export async function syncClerkUser(db: Db, data: ClerkUserWebhookData): Promise<boolean> {
	const clerkUserId = typeof data.id === 'string' ? data.id.trim() : '';
	if (!clerkUserId) return false;
	const existing = (await db
		.prepare(
			`SELECT id, avatar_url, display_name FROM users
			 WHERE clerk_user_id = ? AND kind = 'human'`
		)
		.get(clerkUserId)) as
		{ id: string; avatar_url: string | null; display_name: string } | undefined;
	if (!existing) return false;
	const avatarUrl = sanitizeAvatarUrl(data.image_url);
	const displayName = webhookDisplayName(data);
	if (
		(existing.avatar_url ?? null) === avatarUrl &&
		(!displayName || existing.display_name === displayName)
	) {
		return false;
	}
	await db
		.prepare(
			`UPDATE users SET avatar_url = ?, display_name = COALESCE(?, display_name)
			 WHERE id = ? AND kind = 'human'`
		)
		.run(avatarUrl, displayName, existing.id);
	return true;
}
