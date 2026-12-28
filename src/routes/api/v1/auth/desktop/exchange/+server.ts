import type { RequestHandler } from './$types';
import { apiError, apiErrorFrom, parseJsonBody } from '$lib/server/api';
import { rotateSession, SESSION_COOKIE, sessionCookieOptions } from '$lib/server/auth';
import { getDb } from '$lib/server/db';
import {
	DESKTOP_PRIVATE_HEADERS,
	isSameOriginRequest,
	redeemDesktopCode
} from '$lib/server/desktopSignIn';
import { StatusError } from '$lib/server/errors';
import { enforceRateLimit, ipKey } from '$lib/server/rateLimit';
import { json } from '@sveltejs/kit';

/**
 * Swap a one-time code for a session cookie. The Mac app calls this with `fetch` from an Afterhour
 * page in its own web view. The Origin check stops other sites from signing a visitor in to an
 * account that is not theirs.
 */
export const POST: RequestHandler = async (event) => {
	const { cookies, request, setHeaders, url } = event;
	setHeaders(DESKTOP_PRIVATE_HEADERS);
	if (!isSameOriginRequest(request, url.origin)) return apiError('Forbidden', 403);
	try {
		enforceRateLimit('desktop_sign_in_exchange', ipKey(event));
	} catch (err) {
		if (err instanceof StatusError) return apiErrorFrom(err);
		throw err;
	}
	const db = await getDb();
	const body = await parseJsonBody(request).catch(() => ({}));
	const userId = await redeemDesktopCode(db, body);
	// One answer for every failure, so it does not reveal whether a code exists or was used.
	if (!userId) return apiError('This sign-in is no longer valid. Start again in the app.', 400);
	const token = await rotateSession(db, userId, cookies.get(SESSION_COOKIE));
	cookies.set(SESSION_COOKIE, token, sessionCookieOptions());
	return json({ ok: true });
};
