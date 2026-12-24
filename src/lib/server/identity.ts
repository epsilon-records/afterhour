import type { Db } from './db';
import { getDb } from './db';
import { federationConfig } from './federation';
import { federatedSql } from './federationMembers';

/**
 * Handles here and usernames on the canonical federation service are registered separately, so an
 * equal name says nothing about who owns it. A link exists only while the identity service has
 * recently confirmed that the same sign-in account owns both. Anything else, including an error,
 * means "not linked".
 */
export const DEFAULT_IDENTITY_CHECK_URL = 'https://epsilonkit.id/api/v1/internal/profile-owner';
export const IDENTITY_CHECK_TIMEOUT_MS = 3000;
/** A confirmed link stops being used this long after its last confirmation. */
export const IDENTITY_LINK_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const HOUR_MS = 60 * 60 * 1000;
const RECHECK_AFTER_MS = { match: 6 * HOUR_MS, mismatch: 24 * HOUR_MS, unavailable: HOUR_MS / 4 };
const REFRESH_INTERVAL_MS = 5 * 60 * 1000;
const REFRESH_BATCH_SIZE = 50;

function checkUrl(): string {
	return process.env.AFTERHOUR_IDENTITY_CHECK_URL?.trim() || DEFAULT_IDENTITY_CHECK_URL;
}

/** Which service a result is about. Results from an earlier configuration do not count. */
function currentService(): string {
	return `${federationConfig().canonicalBase} ${checkUrl()}`;
}

export type OwnerCheck = keyof typeof RECHECK_AFTER_MS;

/** The shared secret, or '' when links are off: no secret, or no separate canonical service. */
function checkToken(): string {
	const { domain, canonicalDomain } = federationConfig();
	return domain === canonicalDomain
		? ''
		: (process.env.AFTERHOUR_IDENTITY_CHECK_TOKEN?.trim() ?? '');
}

/** Ask the identity service whether `ownerId` owns `username`. Never throws. */
export async function checkProfileOwner(username: string, ownerId: string): Promise<OwnerCheck> {
	const token = checkToken();
	if (!token) return 'unavailable';
	try {
		const res = await fetch(checkUrl(), {
			method: 'POST',
			headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
			body: JSON.stringify({ username, ownerId }),
			// Never carry the token to another address.
			redirect: 'error',
			// Covers reading the body as well.
			signal: AbortSignal.timeout(IDENTITY_CHECK_TIMEOUT_MS)
		});
		if (res.status !== 200) {
			await res.body?.cancel();
			return 'unavailable';
		}
		const { match } = (await res.json()) as { match?: unknown };
		if (typeof match !== 'boolean') return 'unavailable';
		return match ? 'match' : 'mismatch';
	} catch {
		return 'unavailable';
	}
}

/**
 * Check one account now and store the result, unless a check that started later already did. Only
 * people who joined federation and have a sign-in id are checked.
 */
export async function refreshIdentityLink(
	db: Db,
	userId: string,
	now = Date.now()
): Promise<OwnerCheck | null> {
	if (!checkToken()) return null;
	const user = await db
		.prepare(
			`SELECT u.handle, u.clerk_user_id FROM users u
			 WHERE u.id = ? AND ${federatedSql('u')} AND u.kind = 'human' AND u.clerk_user_id IS NOT NULL`
		)
		.get<{ handle: string; clerk_user_id: string }>(userId);
	if (!user) return null;
	const service = currentService();
	const result = await checkProfileOwner(user.handle, user.clerk_user_id);
	const at = new Date(now).toISOString();
	await db
		.prepare(
			`INSERT INTO identity_links
			   (user_id, username, clerk_user_id, service, verified_at, checked_at, next_check_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT (user_id) DO UPDATE SET
			   username = EXCLUDED.username, clerk_user_id = EXCLUDED.clerk_user_id,
			   service = EXCLUDED.service,
			   verified_at = EXCLUDED.verified_at, checked_at = EXCLUDED.checked_at,
			   next_check_at = EXCLUDED.next_check_at
			 WHERE identity_links.checked_at <= EXCLUDED.checked_at`
		)
		.run(
			userId,
			user.handle,
			user.clerk_user_id,
			service,
			result === 'match' ? at : null,
			at,
			new Date(now + RECHECK_AFTER_MS[result]).toISOString()
		);
	return result;
}

/** Recheck a bounded number of accounts, one at a time. Stops early if the service is unavailable. */
export async function refreshDueIdentityLinks(db: Db, now = Date.now()): Promise<number> {
	if (!checkToken()) return 0;
	const due = await db
		.prepare(
			`SELECT u.id FROM users u LEFT JOIN identity_links l ON l.user_id = u.id
			 WHERE ${federatedSql('u')} AND u.kind = 'human' AND u.clerk_user_id IS NOT NULL
			   AND (l.user_id IS NULL OR l.next_check_at <= ?
			        OR l.username <> u.handle OR l.clerk_user_id <> u.clerk_user_id
			        OR l.service <> ?)
			 ORDER BY l.next_check_at ASC NULLS FIRST LIMIT ?`
		)
		.all<{ id: string }>(new Date(now).toISOString(), currentService(), REFRESH_BATCH_SIZE);
	const startedAt = Date.now();
	let checked = 0;
	for (const { id } of due) {
		const result = await refreshIdentityLink(db, id, now + Date.now() - startedAt);
		checked++;
		if (result === 'unavailable') break;
	}
	return checked;
}

/**
 * Which of these handles have a current, verified link. Reads stored results only. People who have
 * not joined federation have none.
 */
export async function linkedHandles(
	db: Db,
	handles: string[],
	now = Date.now()
): Promise<ReadonlySet<string>> {
	if (!handles.length || !checkToken()) return new Set();
	const rows = await db
		.prepare(
			`SELECT u.handle FROM users u
			 JOIN identity_links l ON l.user_id = u.id
			   AND l.username = u.handle AND l.clerk_user_id = u.clerk_user_id
			 WHERE u.handle = ANY(?::text[]) AND ${federatedSql('u')} AND u.kind = 'human'
			   AND l.service = ? AND l.verified_at > ?`
		)
		.all<{ handle: string }>(
			[...new Set(handles)],
			currentService(),
			new Date(now - IDENTITY_LINK_MAX_AGE_MS).toISOString()
		);
	return new Set(rows.map((row) => row.handle));
}

let refreshTimer: NodeJS.Timeout | null = null;

/** Start the periodic background recheck. Does nothing when links are off or when already started. */
export function startIdentityLinkRefresh(): void {
	if (refreshTimer || !checkToken()) return;
	let running = false;
	const run = async () => {
		if (running) return;
		running = true;
		try {
			await refreshDueIdentityLinks(await getDb());
		} catch {
			console.error('Could not refresh identity links');
		} finally {
			running = false;
		}
	};
	refreshTimer = setInterval(run, REFRESH_INTERVAL_MS);
	refreshTimer.unref();
	void run();
}
