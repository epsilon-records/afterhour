import { DEFAULT_LOCALE, t, type Locale } from './i18n';

export function timeAgo(iso: string | null | undefined, locale: Locale = DEFAULT_LOCALE): string {
	if (!iso) return t(locale, 'format.never');
	const then = new Date(iso).getTime();
	if (Number.isNaN(then)) return '';
	const seconds = Math.max(1, Math.floor((Date.now() - then) / 1000));
	const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'always', style: 'narrow' });
	if (seconds < 60) return rtf.format(-seconds, 'second');
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return rtf.format(-minutes, 'minute');
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return rtf.format(-hours, 'hour');
	const days = Math.floor(hours / 24);
	if (days < 30) return rtf.format(-days, 'day');
	return formatDate(iso, locale);
}

export function formatDate(iso: string, locale: Locale = DEFAULT_LOCALE): string {
	return new Intl.DateTimeFormat(locale, {
		month: 'short',
		day: 'numeric',
		year: 'numeric'
	}).format(new Date(iso));
}

export function formatDateTime(
	iso: string,
	locale: Locale = DEFAULT_LOCALE,
	options: Intl.DateTimeFormatOptions = {
		year: 'numeric',
		month: 'short',
		day: 'numeric',
		hour: '2-digit',
		minute: '2-digit'
	}
): string {
	return new Intl.DateTimeFormat(locale, options).format(new Date(iso));
}

export function formatNumber(
	value: number,
	locale: Locale = DEFAULT_LOCALE,
	options?: Intl.NumberFormatOptions
): string {
	return new Intl.NumberFormat(locale, options).format(value);
}

export function formatRoomTime(iso: string, locale: Locale = DEFAULT_LOCALE): string {
	const d = new Date(iso);
	const diffMs = d.getTime() - Date.now();
	if (diffMs <= 0) return t(locale, 'format.started', { time: timeAgo(iso, locale) });
	const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'always', style: 'narrow' });
	const mins = Math.round(diffMs / 60000);
	if (mins < 60) return rtf.format(mins, 'minute');
	const hours = Math.round(mins / 60);
	if (hours < 48) return rtf.format(hours, 'hour');
	return new Intl.DateTimeFormat(locale, {
		weekday: 'short',
		hour: '2-digit',
		minute: '2-digit'
	}).format(d);
}
