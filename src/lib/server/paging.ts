import { error } from '@sveltejs/kit';
import { decodeTimelineCursor, encodeTimelineCursor, type TimelineCursor } from './cursor';

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 100;

export interface PageOptions {
	limit?: number;
	/** Last row of the previous page of a newest-first list; omit for the first page. */
	before?: TimelineCursor | null;
}

export interface Page<T> {
	items: T[];
	/** Cursor for the following page, or null when this is the last one. */
	next: string | null;
}

export function pageLimit(limit: number | undefined, fallback = DEFAULT_PAGE_SIZE): number {
	if (limit === undefined || !Number.isFinite(limit)) return fallback;
	return Math.min(Math.max(Math.trunc(limit), 1), MAX_PAGE_SIZE);
}

/** Build a page from a query that asked for one row more than `limit`. */
export function toPage<T>(rows: T[], limit: number, position: (row: T) => TimelineCursor): Page<T> {
	const items = rows.slice(0, limit);
	const last = items.at(-1);
	const more = rows.length > limit && last;
	return { items, next: more ? encodeTimelineCursor(position(last)) : null };
}

/** `?limit=` and a cursor from an API request. A malformed cursor is a 400, not page one. */
export function pageParams(
	url: URL,
	cursorParam = 'cursor',
	defaultLimit = DEFAULT_PAGE_SIZE
): { limit: number; before: TimelineCursor | null } {
	const raw = url.searchParams.get(cursorParam);
	const before = decodeTimelineCursor(raw);
	if (raw && !before) error(400, `Invalid ${cursorParam}`);
	const limit = url.searchParams.get('limit');
	return { limit: pageLimit(limit ? Number(limit) : undefined, defaultLimit), before };
}

/** Cursor for a web page, where a malformed one shows the first page. */
export function pageCursor(url: URL, cursorParam = 'cursor'): { before: TimelineCursor | null } {
	return { before: decodeTimelineCursor(url.searchParams.get(cursorParam)) };
}

/** The request URL moved to the following page, or null when there is none. */
export function nextPageUrl(url: URL, next: string | null): string | null {
	if (!next) return null;
	const target = new URL(url);
	target.searchParams.set('cursor', next);
	return target.toString();
}

/** Link from a web page to the following page of one of its lists. */
export function nextPageHref(url: URL, next: string | null, cursorParam = 'cursor'): string | null {
	if (!next) return null;
	const params = new URLSearchParams();
	for (const [key, value] of url.searchParams) {
		// Keys starting with "/" are SvelteKit form action names, not page state.
		if (!key.startsWith('/')) params.append(key, value);
	}
	params.set(cursorParam, next);
	return `?${params}`;
}
