import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { normalizeLocale, type Locale } from '$lib/i18n';
import { serverCentralPreferencesAdapter, setLocaleCookie } from '$lib/server/preferences';

export const GET: RequestHandler = async ({ locals }) => {
	let locale: Locale = locals.locale;
	let synced = false;
	let fallback = false;

	if (locals.user) {
		const remote = await serverCentralPreferencesAdapter().getLanguage();
		if (remote) {
			locale = remote;
			synced = true;
		} else {
			fallback = true;
		}
	}

	return json({ language: locale, locale, synced, fallback });
};

export const PUT: RequestHandler = async ({ request, cookies, locals, url }) => {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return json({ error: 'invalid_json' }, { status: 400 });
	}
	const payload = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
	const locale = normalizeLocale(payload.language ?? payload.locale);
	if (!locale) {
		return json({ error: 'unsupported_locale' }, { status: 400 });
	}

	setLocaleCookie(cookies, locale, url.protocol === 'https:');

	let synced = false;
	let fallback = false;
	if (locals.user) {
		const result = await serverCentralPreferencesAdapter().setLanguage(locale);
		synced = result.ok && !result.fallback;
		fallback = result.fallback;
	}

	return json({ language: locale, locale, synced, fallback });
};
