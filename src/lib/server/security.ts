export const SECURITY_HEADERS = {
	'x-content-type-options': 'nosniff',
	'referrer-policy': 'strict-origin-when-cross-origin',
	'x-frame-options': 'DENY',
	'permissions-policy':
		'camera=(), microphone=(), geolocation=(), payment=(), usb=(), magnetometer=(), gyroscope=(), accelerometer=()'
} as const;

/** Apply baseline security headers to every app response without breaking Clerk OAuth or media. */
export function applySecurityHeaders(headers: Headers): void {
	for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
		// A route may ask for no referrer at all, which is stricter than the default.
		if (name === 'referrer-policy' && headers.get(name) === 'no-referrer') continue;
		headers.set(name, value);
	}
	headers.delete('x-powered-by');
}
