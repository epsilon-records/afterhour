import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import {
	DESKTOP_PRIVATE_HEADERS,
	desktopCallbackUrl,
	desktopStartPath,
	isSameOriginRequest,
	issueDesktopCode,
	parseDesktopRequest
} from '$lib/server/desktopSignIn';
import { StatusError } from '$lib/server/errors';
import { enforceRateLimit, userKey } from '$lib/server/rateLimit';
import { t, type MessageKey } from '$lib/i18n';

const to = (location: string) =>
	new Response(null, { status: 303, headers: { ...DESKTOP_PRIVATE_HEADERS, location } });

/** The answer to the confirmation page: back to the app with a code, or with a refusal. */
export const POST: RequestHandler = async ({ request, locals, url }) => {
	const refuse = (status: number, key: MessageKey, headers: Record<string, string> = {}) =>
		new Response(t(locals.locale, key), {
			status,
			headers: {
				...DESKTOP_PRIVATE_HEADERS,
				'content-type': 'text/plain; charset=utf-8',
				...headers
			}
		});

	// SvelteKit also checks this in production builds, but this route must not depend on that.
	if (!isSameOriginRequest(request, url.origin)) return refuse(403, 'desktopSignIn.invalid');
	const form = await request.formData().catch(() => null);
	const app = form && parseDesktopRequest((name) => form.get(name));
	if (!app) return refuse(400, 'desktopSignIn.invalid');

	const decision = form.get('decision');
	if (decision === 'cancel') return to(desktopCallbackUrl({ error: 'access_denied' }, app.state));
	if (decision !== 'confirm') return refuse(400, 'desktopSignIn.invalid');

	// Signed out, or signed in as someone else, since the page was shown: ask again.
	const user = locals.user;
	if (user?.kind !== 'human' || form.get('account') !== user.id) return to(desktopStartPath(app));
	try {
		enforceRateLimit('desktop_sign_in_confirm', userKey(user.id));
	} catch (err) {
		if (!(err instanceof StatusError)) throw err;
		return refuse(429, 'desktopSignIn.limited', {
			'retry-after': String(err.retryAfterSeconds ?? 60)
		});
	}
	const code = await issueDesktopCode(await getDb(), user.id, app);
	return to(desktopCallbackUrl({ code }, app.state));
};
