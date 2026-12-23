import { error } from '@sveltejs/kit';

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 100;

/** Sort position of the last row on a page. The id breaks ties between equal timestamps. */
export interface PagePosition {
	createdAt: string;
	id: string;
}

export interface PageOptions {
	limit?: number;
	/** Last row of the previous page; omit for the first page. */
	after?: PagePosition | null;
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

export function encodeCursor(position: PagePosition): string {
	return Buffer.from(`${position.createdAt}|${position.id}`).toString('base64url');
}

/** Malformed cursors decode to null. */
export function decodeCursor(raw: string | null | undefined): PagePosition | null {
	if (!raw || raw.length > 300) return null;
	const match = /^(\d{4}-\d{2}-\d{2}T[\d:.]{5,20}Z)\|([\w-]{1,100})$/.exec(
		Buffer.from(raw, 'base64url').toString('utf8')
	);
	return match ? { createdAt: match[1], id: match[2] } : null;
}

/** Build a page from a query that asked for one row more than `limit`. */
export function toPage<T>(rows: T[], limit: number, position: (row: T) => PagePosition): Page<T> {
	const items = rows.slice(0, limit);
	const last = items.at(-1);
	return { items, next: rows.length > limit && last ? encodeCursor(position(last)) : null };
}

/** Read `?limit=` and a cursor from a request URL. A malformed cursor is a 400, not page one. */
export function pageParams(
	url: URL,
	cursorParam = 'cursor',
	defaultLimit = DEFAULT_PAGE_SIZE
): PageOptions & { limit: number } {
	const raw = url.searchParams.get(cursorParam);
	const after = decodeCursor(raw);
	if (raw && !after) error(400, `Invalid ${cursorParam}`);
	const limit = url.searchParams.get('limit');
	return { limit: pageLimit(limit ? Number(limit) : undefined, defaultLimit), after };
}

/** The current URL moved to another page, or null when there is none. */
export function nextPageUrl(url: URL, next: string | null, cursorParam = 'cursor'): string | null {
	if (!next) return null;
	const target = new URL(url);
	target.searchParams.set(cursorParam, next);
	return target.toString();
}

/** Like nextPageUrl, relative to the site, for links in pages. */
export function nextPageHref(url: URL, next: string | null, cursorParam = 'cursor'): string | null {
	if (!next) return null;
	const params = new URLSearchParams(url.search);
	params.set(cursorParam, next);
	return `?${params}`;
}
