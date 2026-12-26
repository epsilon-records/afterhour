import { error, redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { mockAuthAllowed } from '$lib/server/auth';
import { desktopStartPath, parseDesktopRequest } from '$lib/server/desktopSignIn';
import { StatusError } from '$lib/server/errors';
import { enforceRateLimit, ipKey } from '$lib/server/rateLimit';
import { t } from '$lib/i18n';
import { pageSeo } from '$lib/seo';

/** Shows which account the Mac app would get. Opening this page changes nothing. */
export const load: PageServerLoad = async (event) => {
	const { locals, setHeaders, url } = event;
	setHeaders({
		'cache-control': 'no-store',
		'content-security-policy': "frame-ancestors 'none'"
	});
	try {
		enforceRateLimit('desktop_sign_in_start', ipKey(event));
	} catch (err) {
		if (!(err instanceof StatusError)) throw err;
		throw error(429, t(locals.locale, 'desktopSignIn.limited'));
	}
	const request = parseDesktopRequest((name) => url.searchParams.get(name));
	if (!request) throw error(400, t(locals.locale, 'desktopSignIn.invalid'));
	if (!locals.user) {
		// The mock login of local development only exists on the login page.
		const login = mockAuthAllowed() ? '/login' : '/auth/login';
		throw redirect(303, `${login}?next=${encodeURIComponent(desktopStartPath(request))}`);
	}
	if (locals.user.kind !== 'human') {
		throw error(403, t(locals.locale, 'desktopSignIn.invalid'));
	}
	return {
		seo: pageSeo({
			title: t(locals.locale, 'desktopSignIn.title'),
			description: t(locals.locale, 'desktopSignIn.title'),
			path: '/auth/desktop/start',
			noindex: true
		}),
		account: {
			id: locals.user.id,
			handle: locals.user.handle,
			display_name: locals.user.display_name
		},
		request
	};
};
