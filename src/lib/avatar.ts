/**
 * Validate and normalize a remote avatar image URL.
 * Only absolute https URLs are accepted; credentials, whitespace, control
 * characters and characters that are unsafe in attributes are rejected.
 */
export function sanitizeAvatarUrl(raw: unknown): string | null {
	if (typeof raw !== 'string') return null;
	const trimmed = raw.trim();
	if (!trimmed || trimmed.length > 2048) return null;
	for (const ch of trimmed) {
		const code = ch.charCodeAt(0);
		if (code <= 0x20 || code === 0x7f || '"\'<>`\\'.includes(ch)) return null;
	}
	let url: URL;
	try {
		url = new URL(trimmed);
	} catch {
		return null;
	}
	if (url.protocol !== 'https:') return null;
	if (!url.hostname || url.hostname.length > 253) return null;
	if (url.username || url.password) return null;
	if (url.port && url.port !== '443') return null;
	if (url.href.length > 2048) return null;
	return url.href;
}
