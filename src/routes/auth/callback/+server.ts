import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import {
	exchangeOidcToken,
	fetchUserInfoPicture,
	getOidcEndpoints,
	isSuspended,
	OIDC_NEXT_COOKIE,
	OIDC_NONCE_COOKIE,
	OIDC_STATE_COOKIE,
	OIDC_VERIFIER_COOKIE,
	oidcConfigured,
	resolveOidcUser,
	rotateSession,
	safeNext,
	SESSION_COOKIE,
	sessionCookieOptions,
	verifyIdToken
} from '$lib/server/auth';
import { refreshIdentityLink } from '$lib/server/identity';
import { signupOpen } from '$lib/server/settings';

const clearCookie = {
	path: '/',
	httpOnly: true,
	sameSite: 'lax' as const,
	secure: process.env.NODE_ENV === 'production',
	maxAge: 0
};

function clearOidcCookies(cookies: Parameters<RequestHandler>[0]['cookies']): void {
	for (const name of [
		OIDC_STATE_COOKIE,
		OIDC_NONCE_COOKIE,
		OIDC_VERIFIER_COOKIE,
		OIDC_NEXT_COOKIE
	]) {
		cookies.delete(name, clearCookie);
	}
}

export const GET: RequestHandler = async ({ cookies, url }) => {
	if (!oidcConfigured()) {
		throw redirect(303, '/login?error=unconfigured');
	}
	const error = url.searchParams.get('error');
	const code = url.searchParams.get('code') ?? '';
	const state = url.searchParams.get('state') ?? '';
	const storedState = cookies.get(OIDC_STATE_COOKIE) ?? '';
	const storedNonce = cookies.get(OIDC_NONCE_COOKIE) ?? '';
	const verifier = cookies.get(OIDC_VERIFIER_COOKIE) ?? '';
	const next = safeNext(cookies.get(OIDC_NEXT_COOKIE), url.origin);
	clearOidcCookies(cookies);
	if (error) throw redirect(303, `/login?error=${encodeURIComponent(error)}`);
	if (!code || !state || !storedState || !storedNonce || !verifier) {
		throw redirect(303, '/login?error=invalid_request');
	}
	if (state !== storedState) throw redirect(303, '/login?error=invalid_state');

	try {
		const endpoints = await getOidcEndpoints();
		const { idToken, accessToken } = await exchangeOidcToken(endpoints, code, verifier);
		const claims = await verifyIdToken(idToken, endpoints, storedNonce);
		if (!claims.picture && accessToken) {
			claims.picture = await fetchUserInfoPicture(endpoints, accessToken);
		}
		const db = await getDb();
		// Sign-up can be closed from the admin panel; accounts that already exist can still sign in.
		if (!(await signupOpen(db))) {
			const known = await db
				.prepare(
					`SELECT 1 FROM users
					 WHERE clerk_user_id = ? OR (? IS NOT NULL AND lower(email) = ? AND clerk_user_id IS NULL)`
				)
				.get(claims.sub, claims.email, claims.email ?? '');
			if (!known) throw redirect(303, '/login?error=signup_closed');
		}
		const user = await resolveOidcUser(db, claims);
		if (await isSuspended(db, user.id)) throw redirect(303, '/login?error=suspended');
		const previous = cookies.get(SESSION_COOKIE);
		const raw = await rotateSession(db, user.id, previous ?? null);
		cookies.set(SESSION_COOKIE, raw, sessionCookieOptions());
		// Runs after the response: signing in must not wait for, or fail with, the identity service.
		void refreshIdentityLink(db, user.id).catch(() => undefined);
		throw redirect(303, next);
	} catch (err) {
		if (err && typeof err === 'object' && 'status' in err && 'location' in err) throw err;
		throw redirect(303, '/login?error=auth_failed');
	}
};
