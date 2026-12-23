import type { Cookies } from '@sveltejs/kit';
import { LOCALE_COOKIE, type Locale } from '$lib/i18n';
import {
	createCentralPreferencesAdapter,
	DEFAULT_PREFERENCES_URL,
	LOCALE_COOKIE_MAX_AGE,
	type PreferencesAdapter
} from '$lib/i18n/preferences';

export function preferencesUrl(): string {
	return process.env.AFTERHOUR_PREFERENCES_URL?.trim() || DEFAULT_PREFERENCES_URL;
}

export function setLocaleCookie(cookies: Cookies, locale: Locale, secure = false): void {
	cookies.set(LOCALE_COOKIE, locale, {
		path: '/',
		maxAge: LOCALE_COOKIE_MAX_AGE,
		sameSite: 'lax',
		httpOnly: false,
		secure
	});
}

export function serverCentralPreferencesAdapter(token?: string | null): PreferencesAdapter {
	return createCentralPreferencesAdapter({
		url: preferencesUrl(),
		token: token ?? process.env.AFTERHOUR_PREFERENCES_TOKEN?.trim() ?? null
	});
}
