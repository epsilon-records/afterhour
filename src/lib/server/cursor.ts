/** Opaque, URL-safe pagination cursors. Malformed input decodes to null (first page). */
export interface TimelineCursor {
	createdAt: string;
	id: string;
}

export interface ForYouCursor {
	/** Ranking snapshot time (epoch ms); later pages rank as of this moment. */
	asOf: number;
	offset: number;
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

function encode(parts: (string | number)[]): string {
	return Buffer.from(parts.join('|')).toString('base64url');
}

function decode(raw: string | null | undefined): [string, string] | null {
	if (!raw || raw.length > 300) return null;
	const text = Buffer.from(raw, 'base64url').toString('utf8');
	const split = text.indexOf('|');
	if (split < 1 || split === text.length - 1 || text.includes('\0')) return null;
	return [text.slice(0, split), text.slice(split + 1)];
}

export function encodeTimelineCursor(cursor: TimelineCursor): string {
	return encode([cursor.createdAt, cursor.id]);
}

export function decodeTimelineCursor(raw: string | null | undefined): TimelineCursor | null {
	const parts = decode(raw);
	return parts && ISO.test(parts[0]) ? { createdAt: parts[0], id: parts[1] } : null;
}

export function encodeForYouCursor(cursor: ForYouCursor): string {
	return encode([cursor.asOf, cursor.offset]);
}

/** Older and newer pages come from the same ranking for this long. */
export const SNAPSHOT_HOURS = 24;
const SNAPSHOT_MAX_AGE_MS = SNAPSHOT_HOURS * 60 * 60 * 1000;

export function decodeForYouCursor(
	raw: string | null | undefined,
	now: number
): ForYouCursor | null {
	const parts = decode(raw);
	if (!parts || !/^\d{1,15}$/.test(parts[0]) || !/^\d{1,6}$/.test(parts[1])) return null;
	const cursor = { asOf: Number(parts[0]), offset: Number(parts[1]) };
	// Expired or future snapshots restart from a fresh first page.
	return cursor.asOf <= now && now - cursor.asOf <= SNAPSHOT_MAX_AGE_MS ? cursor : null;
}
