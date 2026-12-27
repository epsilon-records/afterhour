import {
	createHash,
	sign as cryptoSign,
	timingSafeEqual,
	verify as cryptoVerify
} from 'node:crypto';

export const HTTP_SIGNATURE_MAX_SKEW_MS = 5 * 60 * 1000;

export interface SigningKey {
	/** Actor key id, usually `${actorId}#main-key`. */
	keyId: string;
	/** PKCS#8 PEM private key used for outgoing ActivityPub requests. */
	privateKeyPem: string;
}

export interface VerifyKeyResult {
	publicKeyPem: string | null;
}

export type SignatureKeyResolver = (
	keyId: string,
	actorId: string
) => Promise<VerifyKeyResult | string | null>;

export interface SignatureVerificationResult {
	ok: boolean;
	reason?: string;
	keyId?: string;
	actorId?: string;
	headers?: string[];
}

function requestTarget(method: string, url: URL): string {
	return `${method.toLowerCase()} ${url.pathname}${url.search}`;
}

function headerValue(headers: Headers | Record<string, string | undefined>, name: string): string {
	if (headers instanceof Headers) return headers.get(name) ?? '';
	const lower = name.toLowerCase();
	for (const [key, value] of Object.entries(headers)) {
		if (key.toLowerCase() === lower && value !== undefined) return String(value);
	}
	return '';
}

function canonicalHeaderValue(
	headers: Headers | Record<string, string | undefined>,
	name: string,
	url: URL
): string {
	if (name === 'host') return headerValue(headers, 'host') || url.host;
	return headerValue(headers, name);
}

export function digestHeaderValue(body: string | Uint8Array): string {
	const bytes = typeof body === 'string' ? Buffer.from(body, 'utf8') : Buffer.from(body);
	return `SHA-256=${createHash('sha256').update(bytes).digest('base64')}`;
}

function verifyDigestHeader(header: string, body: string): boolean {
	const parts = header
		.split(',')
		.map((part) => part.trim())
		.filter(Boolean);
	const sha = parts.find((part) => /^sha-256=/i.test(part));
	if (!sha) return false;
	const expected = sha.slice(sha.indexOf('=') + 1).trim();
	const actual = createHash('sha256').update(Buffer.from(body, 'utf8')).digest('base64');
	const a = Buffer.from(expected);
	const b = Buffer.from(actual);
	return a.length === b.length && timingSafeEqual(a, b);
}

export function parseSignatureHeader(header: string): Record<string, string> | null {
	if (!header.trim()) return null;
	const out: Record<string, string> = {};
	const re = /([A-Za-z][A-Za-z0-9_-]*)=(?:"((?:[^"\\]|\\.)*)"|([^,\s]+))/g;
	let match: RegExpExecArray | null;
	while ((match = re.exec(header))) {
		const key = match[1].toLowerCase();
		const raw = match[2] !== undefined ? match[2].replace(/\\"/g, '"') : match[3];
		out[key] = raw;
	}
	return out.keyid && out.signature ? out : null;
}

export interface BuildSignatureInput {
	method: string;
	url: string | URL;
	body?: string | null;
	key: SigningKey;
	contentType?: string;
	/** Additional request headers that should be included and signed (e.g. accept). */
	extraHeaders?: Record<string, string>;
	now?: Date;
}

/**
 * Build a draft-cavage HTTP Signature (rsa-sha256) plus Digest/Host/Date headers.
 * Deterministic for a given key, URL, body and date; useful for outbound delivery and tests.
 */
export function buildHttpSignatureHeaders(input: BuildSignatureInput): Record<string, string> {
	const url = new URL(String(input.url));
	const method = input.method.toUpperCase();
	const body = input.body ?? '';
	const date = (input.now ?? new Date()).toUTCString();
	const headers: Record<string, string> = {
		host: url.host,
		date,
		...(body ? { digest: digestHeaderValue(body) } : {}),
		...(body
			? { 'content-type': input.contentType ?? 'application/activity+json; charset=utf-8' }
			: {})
	};
	for (const [name, value] of Object.entries(input.extraHeaders ?? {})) {
		headers[name.toLowerCase()] = value;
	}
	const signedNames = [
		'(request-target)',
		'host',
		'date',
		...(headers.digest ? ['digest'] : []),
		...(headers['content-type'] ? ['content-type'] : []),
		...Object.keys(input.extraHeaders ?? {})
			.map((name) => name.toLowerCase())
			.filter((name) => !['host', 'date', 'digest', 'content-type'].includes(name))
	];
	const lines = signedNames.map((name) => {
		if (name === '(request-target)') return `(request-target): ${requestTarget(method, url)}`;
		return `${name}: ${headers[name] ?? ''}`;
	});
	const signingString = lines.join('\n');
	const signature = cryptoSign(
		'RSA-SHA256',
		Buffer.from(signingString),
		input.key.privateKeyPem
	).toString('base64');
	headers.signature = `keyId="${input.key.keyId}",algorithm="rsa-sha256",headers="${signedNames.join(' ')}",signature="${signature}"`;
	// Use conventional casing for network headers while keeping lowercase signature values valid.
	return {
		Host: headers.host,
		Date: headers.date,
		...(headers.digest ? { Digest: headers.digest } : {}),
		...(headers['content-type'] ? { 'Content-Type': headers['content-type'] } : {}),
		...Object.fromEntries(
			Object.entries(headers).filter(
				([key]) => !['host', 'date', 'digest', 'content-type', 'signature'].includes(key)
			)
		),
		Signature: headers.signature
	};
}

export interface VerifySignatureInput {
	method: string;
	url: string | URL;
	headers: Headers | Record<string, string | undefined>;
	body?: string;
	keyResolver: SignatureKeyResolver;
	now?: Date;
	maxSkewMs?: number;
}

/** Verify an inbound ActivityPub HTTP Signature and Digest (when a body is present). */
export async function verifyHttpSignature(
	input: VerifySignatureInput
): Promise<SignatureVerificationResult> {
	const url = new URL(String(input.url));
	const signatureHeader = headerValue(input.headers, 'signature');
	const parsed = parseSignatureHeader(signatureHeader);
	if (!parsed) return { ok: false, reason: 'missing_or_invalid_signature' };
	const keyId = parsed.keyid;
	const actorId = keyId.split('#')[0];
	if (!/^https?:\/\//i.test(actorId)) return { ok: false, reason: 'invalid_key_id' };
	const algorithm = (parsed.algorithm ?? 'rsa-sha256').toLowerCase();
	if (algorithm !== 'rsa-sha256' && algorithm !== 'hs2019') {
		return { ok: false, reason: 'unsupported_algorithm' };
	}
	const signedHeaders = (parsed.headers ?? '(request-target) host date')
		.toLowerCase()
		.split(/\s+/)
		.filter(Boolean);
	if (!signedHeaders.includes('(request-target)') || !signedHeaders.includes('date')) {
		return { ok: false, reason: 'insufficient_signed_headers' };
	}
	const dateHeader = headerValue(input.headers, 'date');
	const dateMs = Date.parse(dateHeader);
	const maxSkew = input.maxSkewMs ?? HTTP_SIGNATURE_MAX_SKEW_MS;
	if (!dateHeader || !Number.isFinite(dateMs)) {
		return { ok: false, reason: 'missing_or_invalid_date' };
	}
	if (Math.abs((input.now ?? new Date()).getTime() - dateMs) > maxSkew) {
		return { ok: false, reason: 'stale_date' };
	}

	const body = input.body ?? '';
	const digest = headerValue(input.headers, 'digest');
	if (body.length > 0 || ['POST', 'PUT', 'PATCH'].includes(input.method.toUpperCase())) {
		if (!digest) return { ok: false, reason: 'missing_digest' };
		if (!verifyDigestHeader(digest, body)) return { ok: false, reason: 'digest_mismatch' };
	} else if (digest && !verifyDigestHeader(digest, body)) {
		return { ok: false, reason: 'digest_mismatch' };
	}

	const lines = signedHeaders.map((name) => {
		if (name === '(request-target)') {
			return `(request-target): ${requestTarget(input.method, url)}`;
		}
		return `${name}: ${canonicalHeaderValue(input.headers, name, url)}`;
	});
	const signingString = lines.join('\n');
	let resolved: VerifyKeyResult | string | null;
	try {
		resolved = await input.keyResolver(keyId, actorId);
	} catch {
		return { ok: false, reason: 'key_resolution_failed' };
	}
	const publicKeyPem = typeof resolved === 'string' ? resolved : (resolved?.publicKeyPem ?? null);
	if (!publicKeyPem) return { ok: false, reason: 'unknown_key' };
	let verified = false;
	try {
		verified = cryptoVerify(
			'RSA-SHA256',
			Buffer.from(signingString),
			publicKeyPem,
			Buffer.from(parsed.signature, 'base64')
		);
	} catch {
		verified = false;
	}
	if (!verified) return { ok: false, reason: 'invalid_signature', keyId, actorId };
	return { ok: true, keyId, actorId, headers: signedHeaders };
}
