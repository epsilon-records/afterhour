/**
 * The one rule for comparing handles: trim, drop a leading @ and lower-case ASCII letters.
 * Unicode case folding is avoided on purpose. It maps some other letters (the Kelvin sign, for
 * example) to ASCII ones, so a look-alike would resolve to somebody else's handle.
 */
export function normalizeHandle(raw: string): string {
	return raw
		.trim()
		.replace(/^@/, '')
		.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

export function isValidHandle(handle: string): boolean {
	return /^[a-z0-9][a-z0-9_-]{1,23}$/.test(handle);
}

/** Names that speak for the product or its staff, or belonged to accounts that were removed. */
const RESERVED_HANDLES = new Set(
	[
		'admin',
		'afterhour',
		'deleted-agent',
		'epsilon',
		'epsilon-records',
		'mana',
		'readtwicebot',
		'support'
	].map(withoutSeparators)
);

function withoutSeparators(handle: string): string {
	return handle.replace(/[-_]/g, '');
}

/** Nobody can register these. Separators do not count, so `epsilon_records` is reserved too. */
export function isReservedHandle(handle: string): boolean {
	return RESERVED_HANDLES.has(withoutSeparators(normalizeHandle(handle)));
}

/** Derive a handle from a display name or email name. May be too short to be valid. */
export function handleFromName(raw: string, maxLength = 24): string {
	const ascii = raw.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
	return normalizeHandle(ascii)
		.replace(/[^a-z0-9_-]+/g, '-')
		.replace(/^[-_]+/, '')
		.slice(0, maxLength)
		.replace(/-+$/, '');
}
