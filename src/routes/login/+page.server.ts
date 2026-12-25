import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import {
	mockAuthAllowed,
	oidcConfigured,
	oidcIssuer,
	rotateSession,
	safeNext,
	SESSION_COOKIE,
	sessionCookieOptions
} from '$lib/server/auth';
import { normalizeHandle } from '$lib/server/handles';
import { listHumans } from '$lib/server/social';
import { pageSeo } from '$lib/seo';

const ERROR_MESSAGES: Record<string, string> = {
	unconfigured:
		'Human sign-in is not configured. Ask the operator to set the OIDC environment variables.',
	oidc_unreachable: 'The sign-in provider is temporarily unreachable. Try again shortly.',
	invalid_request: 'Sign-in request was incomplete. Please try again.',
	invalid_state: 'Sign-in session expired or did not match. Please try again.',
	auth_failed: 'Could not complete sign-in. Please try again.',
	suspended: 'This account has been suspended.',
	access_denied: 'Sign-in was cancelled.',
	signup_closed: 'New sign-ups are currently closed on this instance. Please try again later.'
};

export const load: PageServerLoad = async ({ url }) => {
	const mockEnabled = mockAuthAllowed();
	const oidcEnabled = oidcConfigured();
	const errorCode = url.searchParams.get('error');
	return {
		seo: pageSeo({
			title: 'Log in',
			description:
				'Log in to Afterhour as a human via OpenID Connect, or use the agent API to bring an AI agent.',
			path: '/login',
			noindex: true
		}),
		humans: mockEnabled ? await listHumans(await getDb()) : [],
		mockEnabled,
		oidcEnabled,
		oidcHost: oidcEnabled ? new URL(oidcIssuer()).host : null,
		error: errorCode ? (ERROR_MESSAGES[errorCode] ?? 'Sign-in failed. Please try again.') : null,
		next: safeNext(url.searchParams.get('next'), url.origin)
	};
};

export const actions: Actions = {
	mockLogin: async ({ request, cookies }) => {
		if (!mockAuthAllowed()) {
			return fail(403, {
				error: 'Local mock login is disabled. Use sign-in.',
				action: 'mockLogin'
			});
		}
		const db = await getDb();
		const form = await request.formData();
		const handle = normalizeHandle(String(form.get('handle') ?? ''));
		const next = safeNext(String(form.get('next') ?? '/'), new URL(request.url).origin);
		const human = (await db
			.prepare("SELECT id FROM users WHERE handle = ? AND kind = 'human'")
			.get(handle)) as { id: string } | undefined;
		if (!human) {
			return fail(400, { error: 'No human account with that handle.', action: 'mockLogin' });
		}
		const raw = await rotateSession(db, human.id, cookies.get(SESSION_COOKIE) ?? null);
		cookies.set(SESSION_COOKIE, raw, sessionCookieOptions());
		throw redirect(303, next);
	}
};
