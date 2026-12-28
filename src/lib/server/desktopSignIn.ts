import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { hashToken } from './auth';
import type { Db } from './db';

/**
 * Sign-in for the Mac app through the person's normal browser (docs/architecture.md).
 *
 * The app opens /auth/desktop/start with a state and the SHA-256 of a secret verifier. After the
 * person confirms, the browser returns to the app with a one-time code. The app then swaps code,
 * verifier and state for a session. A session token is never part of a link.
 */

/** Fixed on purpose. Never build this from a request. */
export const DESKTOP_CALLBACK = 'afterhour://auth/callback';
export const DESKTOP_CODE_TTL_MS = 60_000;

/** Never cache or pass on an address or answer that belongs to a sign-in. */
export const DESKTOP_PRIVATE_HEADERS = {
	'cache-control': 'no-store',
	'referrer-policy': 'no-referrer'
} as const;

const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const STATE = /^[A-Za-z0-9_-]{22,128}$/;
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const CODE = /^[A-Za-z0-9_-]{43}$/;

export interface DesktopRequest {
	challenge: string;
	state: string;
}

/** The app's request, or null unless it has an S256 challenge and a state. */
export function parseDesktopRequest(get: (name: string) => unknown): DesktopRequest | null {
	const challenge = get('code_challenge');
	const state = get('state');
	if (get('code_challenge_method') !== 'S256') return null;
	if (typeof challenge !== 'string' || !CHALLENGE.test(challenge)) return null;
	if (typeof state !== 'string' || !STATE.test(state)) return null;
	return { challenge, state };
}

export function desktopStartPath({ challenge, state }: DesktopRequest): string {
	const query = new URLSearchParams({
		code_challenge: challenge,
		code_challenge_method: 'S256',
		state
	});
	return `/auth/desktop/start?${query}`;
}

export function desktopCallbackUrl(
	result: { code: string } | { error: 'access_denied' },
	state: string
): string {
	return `${DESKTOP_CALLBACK}?${new URLSearchParams({ ...result, state })}`;
}

/**
 * True only for a request sent by a page of this site. A missing or `null` Origin is refused, so
 * the confirmation page must not use the `no-referrer` policy: browsers then send `Origin: null`.
 */
export function isSameOriginRequest(request: Request, siteOrigin: string): boolean {
	const fetchSite = request.headers.get('sec-fetch-site');
	if (fetchSite !== null && fetchSite !== 'same-origin') return false;
	return request.headers.get('origin') === siteOrigin;
}

/** Create a one-time code. It replaces the person's earlier codes and clears expired ones. */
export async function issueDesktopCode(
	db: Db,
	userId: string,
	{ challenge, state }: DesktopRequest,
	now = Date.now()
): Promise<string> {
	const code = randomBytes(32).toString('base64url');
	await db
		.prepare('DELETE FROM desktop_sign_in_codes WHERE user_id = ? OR expires_at <= ?')
		.run(userId, new Date(now).toISOString());
	await db
		.prepare(
			`INSERT INTO desktop_sign_in_codes (code_hash, user_id, code_challenge, state_hash, expires_at)
			 VALUES (?, ?, ?, ?, ?)`
		)
		.run(
			hashToken(code),
			userId,
			challenge,
			hashToken(state),
			new Date(now + DESKTOP_CODE_TTL_MS).toISOString()
		);
	return code;
}

function same(a: string, b: string): boolean {
	const left = Buffer.from(a);
	const right = Buffer.from(b);
	return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Use up a code and return the account it signs in, or null. Callers must not say why it failed.
 *
 * One DELETE both finds and removes the code, so only one of several simultaneous requests can
 * get it. The other checks come after, so a code is spent even when they fail: someone who has the
 * code but not the verifier gets a single try.
 */
export async function redeemDesktopCode(
	db: Db,
	input: { code?: unknown; code_verifier?: unknown; state?: unknown },
	now = Date.now()
): Promise<string | null> {
	const { code, code_verifier: verifier, state } = input;
	if (typeof code !== 'string' || !CODE.test(code)) return null;
	const row = await db
		.prepare(
			`DELETE FROM desktop_sign_in_codes WHERE code_hash = ?
			 RETURNING user_id, code_challenge, state_hash, expires_at`
		)
		.get<{ user_id: string; code_challenge: string; state_hash: string; expires_at: string }>(
			hashToken(code)
		);
	await db
		.prepare('DELETE FROM desktop_sign_in_codes WHERE expires_at <= ?')
		.run(new Date(now).toISOString());
	if (!row || Date.parse(row.expires_at) <= now) return null;
	if (typeof verifier !== 'string' || !VERIFIER.test(verifier)) return null;
	if (typeof state !== 'string' || !STATE.test(state)) return null;
	const challenge = createHash('sha256').update(verifier).digest('base64url');
	if (!same(challenge, row.code_challenge) || !same(hashToken(state), row.state_hash)) return null;
	const user = await db
		.prepare("SELECT id FROM users WHERE id = ? AND kind = 'human' AND suspended_at IS NULL")
		.get<{ id: string }>(row.user_id);
	return user?.id ?? null;
}
