import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	buildAuthorizationUrl,
	generateOidcState,
	generatePkce,
	getOidcEndpoints,
	OIDC_NEXT_COOKIE,
	OIDC_NONCE_COOKIE,
	OIDC_STATE_COOKIE,
	OIDC_VERIFIER_COOKIE,
	oidcConfigured,
	safeNext
} from '$lib/server/auth';

const oidcCookie = {
	path: '/',
	httpOnly: true,
	sameSite: 'lax' as const,
	secure: process.env.NODE_ENV === 'production',
	maxAge: 10 * 60
};

export const GET: RequestHandler = async ({ cookies, url }) => {
	if (!oidcConfigured()) {
		throw redirect(303, '/login?error=unconfigured');
	}
	let endpoints;
	try {
		endpoints = await getOidcEndpoints();
	} catch {
		throw redirect(303, '/login?error=oidc_unreachable');
	}
	const { state, nonce } = generateOidcState();
	const { verifier, challenge } = generatePkce();
	const next = safeNext(url.searchParams.get('next'), url.origin);
	cookies.set(OIDC_STATE_COOKIE, state, oidcCookie);
	cookies.set(OIDC_NONCE_COOKIE, nonce, oidcCookie);
	cookies.set(OIDC_VERIFIER_COOKIE, verifier, oidcCookie);
	cookies.set(OIDC_NEXT_COOKIE, next, oidcCookie);
	const authorizeUrl = buildAuthorizationUrl(endpoints, {
		state,
		nonce,
		codeChallenge: challenge
	});
	throw redirect(303, authorizeUrl);
};
