import en from './messages/en.json';
import nl from './messages/nl.json';
import de from './messages/de.json';

export const SUPPORTED_LOCALES = ['en', 'nl', 'de'] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];

export const DEFAULT_LOCALE: Locale = 'en';
export const PREFIXED_LOCALES = ['nl', 'de'] as const satisfies readonly Locale[];
export const LOCALE_COOKIE = 'eps_lang';
export const LOCALE_STORAGE_KEY = 'eps_lang';

export const OG_LOCALES: Record<Locale, string> = {
	en: 'en_US',
	nl: 'nl_NL',
	de: 'de_DE'
};

export const LOCALE_LABELS: Record<Locale, string> = {
	en: 'English',
	nl: 'Nederlands',
	de: 'Deutsch'
};

export type MessageKey = keyof typeof en;
export type MessageCatalog = Record<MessageKey, string>;
export type MessageParams = Record<string, string | number>;

export const CATALOGS: Record<Locale, MessageCatalog> = {
	en,
	nl,
	de
};

const NON_LOCALIZABLE_PREFIXES = [
	'/api/',
	'/auth/',
	'/media/',
	'/.well-known/',
	'/u/',
	'/download/macos/'
];

const NON_LOCALIZABLE_EXACT = new Set([
	'/api',
	'/auth',
	'/logout',
	'/healthz',
	'/robots.txt',
	'/sitemap.xml',
	'/feed.xml',
	'/llms.txt'
]);

export function isLocale(value: unknown): value is Locale {
	return typeof value === 'string' && (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

/** Normalize a locale tag like `nl-NL`, `DE_de`, or `en` to a supported Locale, or null. */
export function normalizeLocale(value: unknown): Locale | null {
	if (typeof value !== 'string') return null;
	const trimmed = value.trim().toLowerCase();
	if (!trimmed) return null;
	if (isLocale(trimmed)) return trimmed;
	const primary = trimmed.split(/[-_]/)[0];
	return isLocale(primary) ? primary : null;
}

/** Translate a message key for the given locale with fallback to English and `{param}` interpolation. */
export function t(
	locale: Locale | null | undefined,
	key: MessageKey,
	params?: MessageParams
): string {
	const safeLocale: Locale = locale && isLocale(locale) ? locale : DEFAULT_LOCALE;
	const template = CATALOGS[safeLocale]?.[key] ?? CATALOGS[DEFAULT_LOCALE][key] ?? key;
	if (!params) return template;
	return template.replace(/\{(\w+)\}/g, (match, name: string) =>
		Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match
	);
}

/** Check whether a pathname is a human-facing page route that may carry a `/nl` or `/de` prefix. */
export function isLocalizablePath(pathname: string): boolean {
	const path = pathname.startsWith('/') ? pathname : `/${pathname}`;
	if (NON_LOCALIZABLE_EXACT.has(path)) return false;
	return !NON_LOCALIZABLE_PREFIXES.some((prefix) => path.startsWith(prefix));
}

/**
 * Strip a leading `/nl` or `/de` locale prefix from a pathname.
 * Returns `{ locale: null, pathname }` when no supported prefix is present.
 * Leaves `/nlx`, `/default`, etc. untouched.
 */
export function stripLocalePrefix(pathname: string): { locale: Locale | null; pathname: string } {
	const normalized = pathname.startsWith('/') ? pathname : `/${pathname}`;
	for (const candidate of PREFIXED_LOCALES) {
		const prefix = `/${candidate}`;
		if (normalized === prefix) return { locale: candidate, pathname: '/' };
		if (normalized.startsWith(`${prefix}/`)) {
			return { locale: candidate, pathname: normalized.slice(prefix.length) };
		}
	}
	return { locale: null, pathname: normalized };
}

/**
 * Prefix a path for `nl` or `de`, preserving English unprefixed paths.
 * Non-localizable endpoints (APIs, feeds, media, auth, logout) are returned unprefixed.
 */
export function localizePath(pathname: string, locale: Locale): string {
	const { pathname: stripped } = stripLocalePrefix(pathname);
	if (!isLocalizablePath(stripped)) return stripped;
	if (locale === DEFAULT_LOCALE) return stripped;
	return stripped === '/' ? `/${locale}` : `/${locale}${stripped}`;
}

export interface AlternateLink {
	hreflang: Locale | 'x-default';
	href: string;
}

/** Build hreflang alternate links (`en`, `nl`, `de`, `x-default`) for a canonical path. */
export function alternateLinks(origin: string, pathname: string): AlternateLink[] {
	const base = origin.replace(/\/+$/, '');
	const { pathname: stripped } = stripLocalePrefix(pathname);
	if (!isLocalizablePath(stripped)) return [];
	const links: AlternateLink[] = SUPPORTED_LOCALES.map((locale) => ({
		hreflang: locale,
		href: `${base}${localizePath(stripped, locale)}`
	}));
	links.push({
		hreflang: 'x-default',
		href: `${base}${localizePath(stripped, DEFAULT_LOCALE)}`
	});
	return links;
}

/** Parse an HTTP `Accept-Language` header and return the highest-priority supported locale, or null. */
export function parseAcceptLanguage(header: string | null | undefined): Locale | null {
	if (!header) return null;
	const entries = header
		.split(',')
		.map((part, index) => {
			const [rawTag, ...params] = part.trim().split(';');
			let q = 1;
			for (const param of params) {
				const match = /^q\s*=\s*([0-9]*\.?[0-9]+)$/i.exec(param.trim());
				if (match) {
					const parsed = Number.parseFloat(match[1]);
					if (!Number.isNaN(parsed)) q = Math.min(1, Math.max(0, parsed));
				}
			}
			const locale = normalizeLocale(rawTag);
			return locale ? { locale, q, index } : null;
		})
		.filter(
			(entry): entry is { locale: Locale; q: number; index: number } =>
				entry !== null && entry.q > 0
		)
		.sort((a, b) => b.q - a.q || a.index - b.index);
	return entries[0]?.locale ?? null;
}

/** Resolve request locale: URL prefix > `eps_lang` cookie > `Accept-Language` > `en`. */
export function resolveLocale(input: {
	pathname: string;
	cookieLocale?: string | null;
	acceptLanguage?: string | null;
}): { locale: Locale; localeFromPath: boolean } {
	const fromPath = stripLocalePrefix(input.pathname).locale;
	if (fromPath) return { locale: fromPath, localeFromPath: true };
	const fromCookie = normalizeLocale(input.cookieLocale);
	if (fromCookie) return { locale: fromCookie, localeFromPath: false };
	const fromHeader = parseAcceptLanguage(input.acceptLanguage);
	if (fromHeader) return { locale: fromHeader, localeFromPath: false };
	return { locale: DEFAULT_LOCALE, localeFromPath: false };
}
