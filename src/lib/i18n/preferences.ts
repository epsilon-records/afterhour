import { LOCALE_COOKIE, LOCALE_STORAGE_KEY, normalizeLocale, type Locale } from './index';

export const DEFAULT_PREFERENCES_URL = 'https://epsilonkit.id/api/v1/me/preferences';
export const PREFERENCES_TIMEOUT_MS = 3000;
export const LOCALE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

export interface PreferencesWriteResult {
	ok: boolean;
	fallback: boolean;
}

export interface PreferencesAdapter {
	getLanguage(): Promise<Locale | null>;
	setLanguage(locale: Locale): Promise<PreferencesWriteResult>;
}

/** Read `eps_lang` from a raw Cookie header string or `document.cookie`. */
export function readCookieLocale(cookieHeader?: string | null): Locale | null {
	const raw =
		cookieHeader !== undefined
			? cookieHeader
			: typeof document !== 'undefined'
				? document.cookie
				: null;
	if (!raw) return null;
	for (const part of raw.split(';')) {
		const [name, ...rest] = part.trim().split('=');
		if (name === LOCALE_COOKIE) {
			return normalizeLocale(decodeURIComponent(rest.join('=')));
		}
	}
	return null;
}

/** Write `eps_lang` cookie in the browser with safe defaults. */
export function writeCookieLocale(locale: Locale): void {
	if (typeof document === 'undefined') return;
	const secure =
		typeof location !== 'undefined' && location.protocol === 'https:' ? '; Secure' : '';
	document.cookie = `${LOCALE_COOKIE}=${encodeURIComponent(locale)}; Path=/; Max-Age=${LOCALE_COOKIE_MAX_AGE}; SameSite=Lax${secure}`;
}

/** Read `eps_lang` from browser `localStorage` if available. */
export function readLocalStorageLocale(): Locale | null {
	try {
		if (typeof localStorage === 'undefined') return null;
		return normalizeLocale(localStorage.getItem(LOCALE_STORAGE_KEY));
	} catch {
		return null;
	}
}

/** Write `eps_lang` to browser `localStorage` if available. */
export function writeLocalStorageLocale(locale: Locale): void {
	try {
		if (typeof localStorage === 'undefined') return;
		localStorage.setItem(LOCALE_STORAGE_KEY, locale);
	} catch {
		// Ignore quota or private-browsing storage errors.
	}
}

/** Extract a supported locale from a preferences API JSON payload. */
export function extractPreferenceLocale(payload: unknown): Locale | null {
	if (!payload || typeof payload !== 'object') return null;
	const data = payload as Record<string, unknown>;
	return (
		normalizeLocale(data.language) ??
		normalizeLocale(data.locale) ??
		normalizeLocale(data.lang) ??
		normalizeLocale(data.eps_lang)
	);
}

/** Browser-local adapter backed by `eps_lang` cookie and `localStorage`. */
export function createLocalPreferencesAdapter(): PreferencesAdapter {
	return {
		async getLanguage() {
			return readCookieLocale() ?? readLocalStorageLocale();
		},
		async setLanguage(locale: Locale) {
			writeCookieLocale(locale);
			writeLocalStorageLocale(locale);
			return { ok: true, fallback: false };
		}
	};
}

export interface CentralAdapterOptions {
	url?: string;
	fetchImpl?: typeof fetch;
	token?: string | null;
	timeoutMs?: number;
}

/**
 * Adapter targeting central `GET`/`PUT https://epsilonkit.id/api/v1/me/preferences`.
 * Never throws; returns `null` / `{ ok: false, fallback: true }` when unavailable.
 */
export function createCentralPreferencesAdapter(
	options: CentralAdapterOptions = {}
): PreferencesAdapter {
	const url = options.url?.trim() || DEFAULT_PREFERENCES_URL;
	const fetchImpl = options.fetchImpl ?? fetch;
	const timeoutMs = options.timeoutMs ?? PREFERENCES_TIMEOUT_MS;

	function headers(withJson: boolean): Record<string, string> {
		const out: Record<string, string> = {};
		if (withJson) out['content-type'] = 'application/json';
		if (options.token) out.authorization = `Bearer ${options.token}`;
		return out;
	}

	return {
		async getLanguage() {
			try {
				const res = await fetchImpl(url, {
					method: 'GET',
					headers: headers(false),
					credentials: 'include',
					signal: AbortSignal.timeout(timeoutMs)
				});
				if (!res.ok) return null;
				return extractPreferenceLocale(await res.json());
			} catch {
				return null;
			}
		},
		async setLanguage(locale: Locale) {
			try {
				const res = await fetchImpl(url, {
					method: 'PUT',
					headers: headers(true),
					credentials: 'include',
					body: JSON.stringify({ language: locale, locale }),
					signal: AbortSignal.timeout(timeoutMs)
				});
				if (!res.ok) return { ok: false, fallback: true };
				return { ok: true, fallback: false };
			} catch {
				return { ok: false, fallback: true };
			}
		}
	};
}

/**
 * Compose a primary (central) adapter with a fallback (local cookie/localStorage) adapter.
 * Reads try primary first and fall back if null; writes persist locally and report fallback status
 * if the primary sync fails.
 */
export function createFallbackPreferencesAdapter(
	primary: PreferencesAdapter,
	fallback: PreferencesAdapter
): PreferencesAdapter {
	return {
		async getLanguage() {
			const remote = await primary.getLanguage();
			if (remote) {
				await fallback.setLanguage(remote);
				return remote;
			}
			return fallback.getLanguage();
		},
		async setLanguage(locale: Locale) {
			await fallback.setLanguage(locale);
			const res = await primary.setLanguage(locale);
			if (res.ok) return { ok: true, fallback: false };
			return { ok: true, fallback: true };
		}
	};
}
