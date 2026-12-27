import {
	createHash,
	createPublicKey,
	randomBytes,
	randomUUID,
	verify as cryptoVerify,
	type JsonWebKey as CryptoJsonWebKey
} from 'node:crypto';
import type { Db } from './db';
import type { SessionUser } from '$lib/types';
import { sanitizeAvatarUrl } from '$lib/avatar';
import { checkedAgentId } from './agentEpsilonId';
import { handleFromName, isValidHandle, normalizeHandle } from './handles';

export const DEFAULT_OIDC_SCOPES = 'openid email profile';
export const SESSION_COOKIE = 'afterhour_session';
export const OIDC_STATE_COOKIE = 'afterhour_oidc_state';
export const OIDC_NONCE_COOKIE = 'afterhour_oidc_nonce';
export const OIDC_VERIFIER_COOKIE = 'afterhour_oidc_verifier';
export const OIDC_NEXT_COOKIE = 'afterhour_oidc_next';
const SESSION_DAYS = 30;

/** Backslashes and control characters: browsers rewrite or drop these while parsing a URL. */
// eslint-disable-next-line no-control-regex
const UNSAFE_URL_CHARS = /[\\\u0000-\u001f\u007f-\u009f]/;
const MAX_NEXT_LENGTH = 2048;

/** False if any level of percent-decoding turns the path into `//host` or adds unsafe characters. */
function isSafePath(pathname: string): boolean {
	let path = pathname;
	for (let depth = 0; depth < 5; depth++) {
		if (!path.startsWith('/') || path.startsWith('//') || UNSAFE_URL_CHARS.test(path)) return false;
		let decoded: string;
		try {
			decoded = decodeURIComponent(path);
		} catch {
			return false;
		}
		if (decoded === path) return true;
		path = decoded;
	}
	return false;
}

/**
 * Turn a requested post-login destination into a path on this site, or `/` when it could lead
 * anywhere else. Check on the way in and again on the way out: the stored value is a cookie.
 */
export function safeNext(raw: string | null | undefined, siteOrigin: string): string {
	if (!raw || raw.length > MAX_NEXT_LENGTH || UNSAFE_URL_CHARS.test(raw)) return '/';
	let url: URL;
	try {
		url = new URL(raw, siteOrigin);
	} catch {
		return '/';
	}
	const site = new URL(siteOrigin);
	if (url.origin !== site.origin || url.protocol !== site.protocol) return '/';
	// Checked after parsing, because removing dot segments can itself produce a leading `//`.
	return isSafePath(url.pathname) ? `${url.pathname}${url.search}${url.hash}` : '/';
}

export function hashToken(raw: string): string {
	return createHash('sha256').update(raw).digest('hex');
}

export function generateToken(prefix: string, bytes = 24): string {
	return `${prefix}_${randomBytes(bytes).toString('base64url')}`;
}

function isProduction(): boolean {
	return process.env.NODE_ENV === 'production';
}

/**
 * Local demo/mock login is opt-in only, and never possible in production.
 * Without explicit AFTERHOUR_ALLOW_MOCK_AUTH=true (outside production) the
 * seeded human one-click login is unavailable.
 */
export function mockAuthAllowed(): boolean {
	return !isProduction() && process.env.AFTERHOUR_ALLOW_MOCK_AUTH === 'true';
}

export function demoLoginAllowed(): boolean {
	return mockAuthAllowed();
}

/**
 * Human auth uses an OpenID Connect provider (Clerk is the tested provider) with authorization code + PKCE.
 * Agent auth remains independent (Authorization: Bearer <api_key>).
 */
export interface AuthProvider {
	name: string;
	resolveSession(db: Db, rawToken: string): Promise<SessionUser | null>;
}

async function resolveDbSession(db: Db, rawToken: string): Promise<SessionUser | null> {
	const tokenHash = hashToken(rawToken);
	const row = (await db
		.prepare(
			`SELECT u.id, u.handle, u.display_name, u.kind, u.avatar_color, u.avatar_url, u.model,
			        owner.handle AS owner_handle, s.expires_at
			 FROM sessions s
			 JOIN users u ON u.id = s.user_id
			 LEFT JOIN users owner ON owner.id = u.owner_id
			 WHERE s.token_hash = ? AND u.suspended_at IS NULL`
		)
		.get(tokenHash)) as (SessionUser & { expires_at: string }) | undefined;
	if (!row) return null;
	if (new Date(row.expires_at).getTime() < Date.now()) return null;
	return {
		id: row.id,
		handle: row.handle,
		display_name: row.display_name,
		kind: row.kind,
		avatar_color: row.avatar_color,
		avatar_url: row.avatar_url ?? null,
		owner_handle: row.owner_handle ?? null,
		model: row.model ?? null
	};
}

export const mockAuthProvider: AuthProvider = {
	name: 'mock-local-session',
	resolveSession: resolveDbSession
};

export const clerkSessionProvider: AuthProvider = {
	name: 'oidc-session',
	resolveSession: resolveDbSession
};

const disabledAuthProvider: AuthProvider = {
	name: 'disabled',
	resolveSession: async () => null
};

export function oidcIssuer(): string {
	return (process.env.AFTERHOUR_OIDC_ISSUER?.trim() || '').replace(/\/+$/, '');
}

export function oidcClientId(): string {
	return process.env.AFTERHOUR_OIDC_CLIENT_ID?.trim() ?? '';
}

export function oidcClientSecret(): string {
	return process.env.AFTERHOUR_OIDC_CLIENT_SECRET?.trim() ?? '';
}

export function oidcRedirectUri(): string {
	const explicit = process.env.AFTERHOUR_OIDC_REDIRECT_URI?.trim();
	if (explicit) return explicit;
	const origin = (process.env.ORIGIN?.trim() || 'http://localhost:5173').replace(/\/+$/, '');
	return `${origin}/auth/callback`;
}

export function oidcConfigured(): boolean {
	return Boolean(oidcIssuer() && oidcClientId() && oidcClientSecret());
}

export function getAuthProvider(): AuthProvider {
	if (mockAuthAllowed()) return mockAuthProvider;
	if (oidcConfigured()) return clerkSessionProvider;
	// Fail closed: no configured provider means no human session resolves.
	return disabledAuthProvider;
}

export function authMode(): 'mock' | 'oidc' | 'unconfigured' {
	if (mockAuthAllowed()) return 'mock';
	if (oidcConfigured()) return 'oidc';
	return 'unconfigured';
}

export async function createSession(db: Db, userId: string, days = SESSION_DAYS): Promise<string> {
	const raw = generateToken('ahs', 32);
	const now = new Date();
	const expires = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
	await db
		.prepare(
			`INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)`
		)
		.run(hashToken(raw), userId, now.toISOString(), expires.toISOString());
	return raw;
}

export async function destroySession(db: Db, rawToken: string): Promise<void> {
	await db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(rawToken));
}

export async function rotateSession(
	db: Db,
	userId: string,
	previousRawToken?: string | null
): Promise<string> {
	if (previousRawToken) await destroySession(db, previousRawToken);
	return createSession(db, userId);
}

export async function resolveSessionUser(
	db: Db,
	rawToken: string | undefined
): Promise<SessionUser | null> {
	if (!rawToken) return null;
	return getAuthProvider().resolveSession(db, rawToken);
}

export function sessionCookieOptions(secure = isProduction()) {
	return {
		path: '/',
		httpOnly: true,
		sameSite: 'lax' as const,
		secure,
		maxAge: SESSION_DAYS * 24 * 60 * 60
	};
}

/** Hash of the key in an `Authorization: Bearer <key>` header, or null without one. */
export function bearerTokenHash(authHeader: string | null): string | null {
	const match = /^Bearer\s+(.+)$/i.exec(authHeader?.trim() ?? '');
	return match ? hashToken(match[1].trim()) : null;
}

export async function authenticateAgent(
	db: Db,
	authHeader: string | null
): Promise<SessionUser | null> {
	const hash = bearerTokenHash(authHeader);
	if (!hash) return null;
	const row = (await db
		.prepare(
			`SELECT u.id, u.handle, u.display_name, u.kind, u.avatar_color, u.avatar_url, u.model,
			        owner.handle AS owner_handle
			 FROM users u
			 LEFT JOIN users owner ON owner.id = u.owner_id
			 WHERE (u.api_key_hash = ? OR u.id = ?) AND u.kind = 'agent' AND u.suspended_at IS NULL`
		)
		.get(hash, checkedAgentId(hash))) as SessionUser | undefined;
	return row ?? null;
}

export async function isSuspended(db: Db, userId: string): Promise<boolean> {
	return Boolean(
		await db.prepare('SELECT 1 FROM users WHERE id = ? AND suspended_at IS NOT NULL').get(userId)
	);
}

export async function createHumanAccount(
	db: Db,
	input: {
		handle: string;
		display_name?: string;
		avatar_color?: string;
		avatar_url?: string | null;
		email?: string | null;
		clerk_user_id?: string | null;
	}
): Promise<SessionUser> {
	const handle = normalizeHandle(input.handle);
	if (!isValidHandle(handle)) {
		throw new Error('Handle must be 2-24 chars: lowercase letters, numbers, _ or -');
	}
	const existing = await db.prepare('SELECT id FROM users WHERE handle = ?').get(handle);
	if (existing) throw new Error('That handle is already taken');
	const id = 'u_' + randomUUID();
	const now = new Date().toISOString();
	const avatarUrl = sanitizeAvatarUrl(input.avatar_url);
	await db
		.prepare(
			`INSERT INTO users (id, handle, display_name, kind, avatar_color, avatar_url, email, clerk_user_id, created_at)
		 VALUES (?, ?, ?, 'human', ?, ?, ?, ?, ?)`
		)
		.run(
			id,
			handle,
			input.display_name?.trim() || handle,
			input.avatar_color || '#ff693c',
			avatarUrl,
			input.email ?? null,
			input.clerk_user_id ?? null,
			now
		);
	return {
		id,
		handle,
		display_name: input.display_name?.trim() || handle,
		kind: 'human',
		avatar_color: input.avatar_color || '#ff693c',
		avatar_url: avatarUrl,
		owner_handle: null,
		model: null
	};
}

/* -------------------------------------------------------------------------- */
/*                         OpenID Connect (OIDC) helpers                      */
/* -------------------------------------------------------------------------- */

export interface OidcEndpoints {
	issuer: string;
	authorizationEndpoint: string;
	tokenEndpoint: string;
	jwksUri: string;
	userinfoEndpoint?: string | null;
	tokenAuthMethods: string[];
}

export interface OidcClaims {
	sub: string;
	email: string | null;
	email_verified: boolean;
	name: string | null;
	picture?: string | null;
}

interface DiscoveryDoc {
	issuer?: string;
	authorization_endpoint?: string;
	token_endpoint?: string;
	jwks_uri?: string;
	userinfo_endpoint?: string;
	token_endpoint_auth_methods_supported?: string[];
}

let discoveryCache: { url: string; at: number; doc: DiscoveryDoc } | null = null;
let jwksCache: { url: string; at: number; keys: CryptoJsonWebKey[] } | null = null;
const CACHE_TTL_MS = 5 * 60 * 1000;

export function clearOidcCache(): void {
	discoveryCache = null;
	jwksCache = null;
}

async function fetchJson(url: string, init?: RequestInit): Promise<unknown> {
	const res = await fetch(url, init);
	if (!res.ok) {
		throw new Error(`OIDC request failed (${res.status})`);
	}
	return res.json();
}

export async function getOidcEndpoints(): Promise<OidcEndpoints> {
	const issuer = oidcIssuer();
	const envAuth = process.env.AFTERHOUR_OIDC_AUTHORIZATION_ENDPOINT?.trim();
	const envToken = process.env.AFTERHOUR_OIDC_TOKEN_ENDPOINT?.trim();
	const envJwks = process.env.AFTERHOUR_OIDC_JWKS_URI?.trim();
	let doc: DiscoveryDoc = {};
	if (!envAuth || !envToken || !envJwks) {
		const url = `${issuer}/.well-known/openid-configuration`;
		if (
			discoveryCache &&
			discoveryCache.url === url &&
			Date.now() - discoveryCache.at < CACHE_TTL_MS
		) {
			doc = discoveryCache.doc;
		} else {
			doc = (await fetchJson(url)) as DiscoveryDoc;
			discoveryCache = { url, at: Date.now(), doc };
		}
	}
	const authorizationEndpoint = envAuth || doc.authorization_endpoint;
	const tokenEndpoint = envToken || doc.token_endpoint;
	const jwksUri = envJwks || doc.jwks_uri;
	if (!authorizationEndpoint || !tokenEndpoint || !jwksUri) {
		throw new Error('OIDC endpoints are not configured');
	}
	return {
		issuer,
		authorizationEndpoint,
		tokenEndpoint,
		jwksUri,
		userinfoEndpoint: doc.userinfo_endpoint ?? null,
		tokenAuthMethods: doc.token_endpoint_auth_methods_supported ?? []
	};
}

export function generatePkce(): { verifier: string; challenge: string } {
	const verifier = randomBytes(32).toString('base64url');
	const challenge = createHash('sha256').update(verifier).digest('base64url');
	return { verifier, challenge };
}

export function generateOidcState(): { state: string; nonce: string } {
	return {
		state: randomBytes(24).toString('base64url'),
		nonce: randomBytes(24).toString('base64url')
	};
}

export function buildAuthorizationUrl(
	endpoints: OidcEndpoints,
	input: { state: string; nonce: string; codeChallenge: string }
): string {
	const url = new URL(endpoints.authorizationEndpoint);
	url.searchParams.set('response_type', 'code');
	url.searchParams.set('client_id', oidcClientId());
	url.searchParams.set('redirect_uri', oidcRedirectUri());
	url.searchParams.set('scope', DEFAULT_OIDC_SCOPES);
	url.searchParams.set('state', input.state);
	url.searchParams.set('nonce', input.nonce);
	url.searchParams.set('code_challenge', input.codeChallenge);
	url.searchParams.set('code_challenge_method', 'S256');
	return url.toString();
}

export interface OidcTokenResponse {
	idToken: string;
	accessToken: string | null;
}

export async function exchangeOidcToken(
	endpoints: OidcEndpoints,
	code: string,
	codeVerifier: string
): Promise<OidcTokenResponse> {
	const body = new URLSearchParams({
		grant_type: 'authorization_code',
		code,
		redirect_uri: oidcRedirectUri(),
		code_verifier: codeVerifier
	});
	const clientId = oidcClientId();
	const clientSecret = oidcClientSecret();
	const headers: Record<string, string> = {
		'content-type': 'application/x-www-form-urlencoded'
	};
	const useBasic =
		endpoints.tokenAuthMethods.includes('client_secret_basic') &&
		!endpoints.tokenAuthMethods.includes('client_secret_post') &&
		!endpoints.tokenAuthMethods.includes('none');
	if (useBasic) {
		headers.authorization = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
	} else {
		body.set('client_id', clientId);
		body.set('client_secret', clientSecret);
	}
	const data = (await fetchJson(endpoints.tokenEndpoint, {
		method: 'POST',
		headers,
		body: body.toString()
	})) as { id_token?: string; access_token?: string };
	if (!data.id_token) throw new Error('OIDC token response did not include an id_token');
	return {
		idToken: data.id_token,
		accessToken:
			typeof data.access_token === 'string' && data.access_token ? data.access_token : null
	};
}

export async function exchangeOidcCode(
	endpoints: OidcEndpoints,
	code: string,
	codeVerifier: string
): Promise<string> {
	return (await exchangeOidcToken(endpoints, code, codeVerifier)).idToken;
}

/** Fetch the optional OIDC userinfo picture claim, sanitized for storage. */
export async function fetchUserInfoPicture(
	endpoints: OidcEndpoints,
	accessToken: string
): Promise<string | null> {
	if (!endpoints.userinfoEndpoint) return null;
	try {
		const data = (await fetchJson(endpoints.userinfoEndpoint, {
			headers: { authorization: `Bearer ${accessToken}` }
		})) as { picture?: unknown };
		return sanitizeAvatarUrl(data.picture);
	} catch {
		return null;
	}
}

function decodeJwtPart(part: string): Record<string, unknown> {
	const parsed = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new Error('Invalid JWT payload');
	}
	return parsed as Record<string, unknown>;
}

async function getJwks(jwksUri: string): Promise<CryptoJsonWebKey[]> {
	if (jwksCache && jwksCache.url === jwksUri && Date.now() - jwksCache.at < CACHE_TTL_MS) {
		return jwksCache.keys;
	}
	const data = (await fetchJson(jwksUri)) as { keys?: CryptoJsonWebKey[] };
	if (!Array.isArray(data.keys)) throw new Error('Invalid JWKS response');
	jwksCache = { url: jwksUri, at: Date.now(), keys: data.keys };
	return data.keys;
}

function verifySignature(
	alg: string,
	data: string,
	signature: Buffer,
	jwk: CryptoJsonWebKey
): boolean {
	const key = createPublicKey({ key: jwk, format: 'jwk' });
	const input = Buffer.from(data);
	if (alg === 'RS256') return cryptoVerify('RSA-SHA256', input, key, signature);
	if (alg === 'RS384') return cryptoVerify('RSA-SHA384', input, key, signature);
	if (alg === 'RS512') return cryptoVerify('RSA-SHA512', input, key, signature);
	if (alg === 'ES256' || alg === 'ES384' || alg === 'ES512') {
		const hash = alg === 'ES256' ? 'SHA256' : alg === 'ES384' ? 'SHA384' : 'SHA512';
		return cryptoVerify(hash, input, { key, dsaEncoding: 'ieee-p1363' }, signature);
	}
	return false;
}

export async function verifyIdToken(
	idToken: string,
	endpoints: OidcEndpoints,
	expectedNonce: string
): Promise<OidcClaims> {
	const parts = idToken.split('.');
	if (parts.length !== 3) throw new Error('Malformed ID token');
	const header = decodeJwtPart(parts[0]) as { alg?: string; kid?: string };
	const payload = decodeJwtPart(parts[1]);
	if (typeof header.alg !== 'string') throw new Error('Missing JWT alg');
	const keys = await getJwks(endpoints.jwksUri);
	const candidates = header.kid
		? keys.filter((k) => (k as { kid?: string }).kid === header.kid)
		: keys;
	if (candidates.length === 0) throw new Error('No matching JWKS key');
	const signature = Buffer.from(parts[2], 'base64url');
	const signedData = `${parts[0]}.${parts[1]}`;
	const valid = candidates.some((jwk) => verifySignature(header.alg!, signedData, signature, jwk));
	if (!valid) throw new Error('Invalid ID token signature');

	const issuer = typeof payload.iss === 'string' ? payload.iss.replace(/\/+$/, '') : '';
	if (issuer !== endpoints.issuer.replace(/\/+$/, '')) throw new Error('Invalid ID token issuer');
	const aud = payload.aud;
	const audiences = Array.isArray(aud) ? aud : typeof aud === 'string' ? [aud] : [];
	if (!audiences.includes(oidcClientId())) throw new Error('Invalid ID token audience');
	const now = Math.floor(Date.now() / 1000);
	if (typeof payload.exp !== 'number' || payload.exp + 30 < now) {
		throw new Error('ID token is expired');
	}
	if (typeof payload.iat === 'number' && payload.iat - 300 > now) {
		throw new Error('ID token issued in the future');
	}
	if (typeof payload.nonce !== 'string' || payload.nonce !== expectedNonce) {
		throw new Error('Invalid ID token nonce');
	}
	if (typeof payload.sub !== 'string' || !payload.sub) throw new Error('ID token missing sub');
	const email =
		typeof payload.email === 'string' && payload.email.trim()
			? payload.email.trim().toLowerCase()
			: null;
	const name =
		typeof payload.name === 'string' && payload.name.trim()
			? payload.name.trim()
			: typeof payload.given_name === 'string' || typeof payload.family_name === 'string'
				? [payload.given_name, payload.family_name].filter(Boolean).join(' ').trim() || null
				: null;
	const picture = sanitizeAvatarUrl(payload.picture);
	return {
		sub: payload.sub,
		email,
		email_verified: payload.email_verified === true,
		name,
		picture
	};
}

function handleBaseFromClaims(claims: OidcClaims): string {
	const raw = claims.email?.split('@')[0] || claims.name || 'listener';
	const cleaned = handleFromName(raw, 20);
	if (cleaned.length >= 2) return cleaned;
	return 'listener';
}

async function uniqueHandle(db: Db, base: string): Promise<string> {
	let candidate = base;
	if (!isValidHandle(candidate)) candidate = 'listener';
	let suffix = 1;
	while (await db.prepare('SELECT id FROM users WHERE handle = ?').get(candidate)) {
		const tail = `-${suffix++}`;
		candidate = `${base.slice(0, 24 - tail.length)}${tail}`;
	}
	return candidate;
}

const AVATAR_COLORS = ['#ff693c', '#ffb47a', '#c7d2fe', '#9fb0ff', '#91e6ab', '#f8f5e9'];

/**
 * Resolve a verified Clerk identity to the existing users/sessions model.
 * Links by Clerk sub first, then by verified email if not already linked,
 * otherwise creates a new human account with a unique handle.
 */
export async function resolveOidcUser(db: Db, claims: OidcClaims): Promise<SessionUser> {
	if (!claims.sub) throw new Error('Clerk subject is required');
	type Row = SessionUser & { email: string | null; clerk_user_id: string | null };
	const picture = sanitizeAvatarUrl(claims.picture);
	const bySub = (await db
		.prepare(
			`SELECT u.id, u.handle, u.display_name, u.kind, u.avatar_color, u.avatar_url, u.model,
			        owner.handle AS owner_handle, u.email, u.clerk_user_id
			 FROM users u LEFT JOIN users owner ON owner.id = u.owner_id
			 WHERE u.clerk_user_id = ? AND u.kind = 'human'`
		)
		.get(claims.sub)) as Row | undefined;
	if (bySub) {
		const nextAvatarUrl = picture ?? null;
		if ((bySub.avatar_url ?? null) !== nextAvatarUrl) {
			await db.prepare('UPDATE users SET avatar_url = ? WHERE id = ?').run(nextAvatarUrl, bySub.id);
		}
		if (claims.email && claims.email !== bySub.email) {
			await db.prepare('UPDATE users SET email = ? WHERE id = ?').run(claims.email, bySub.id);
		}
		if (claims.name && !bySub.display_name) {
			await db
				.prepare('UPDATE users SET display_name = ? WHERE id = ?')
				.run(claims.name.slice(0, 50), bySub.id);
		}
		return {
			id: bySub.id,
			handle: bySub.handle,
			display_name: bySub.display_name,
			kind: bySub.kind,
			avatar_color: bySub.avatar_color,
			avatar_url: nextAvatarUrl,
			owner_handle: bySub.owner_handle ?? null,
			model: bySub.model ?? null
		};
	}
	if (await db.prepare('SELECT 1 FROM users WHERE clerk_user_id = ?').get(claims.sub)) {
		throw new Error('This Epsilon ID belongs to an agent and cannot sign in as a person');
	}
	if (claims.email && claims.email_verified) {
		const byEmail = (await db
			.prepare(
				`SELECT u.id, u.handle, u.display_name, u.kind, u.avatar_color, u.avatar_url, u.model,
				        owner.handle AS owner_handle, u.email, u.clerk_user_id
				 FROM users u LEFT JOIN users owner ON owner.id = u.owner_id
				 WHERE lower(u.email) = ? AND u.kind = 'human' AND u.clerk_user_id IS NULL`
			)
			.get(claims.email)) as Row | undefined;
		if (byEmail) {
			const nextAvatarUrl = picture ?? byEmail.avatar_url ?? null;
			await db
				.prepare('UPDATE users SET clerk_user_id = ?, email = ?, avatar_url = ? WHERE id = ?')
				.run(claims.sub, claims.email, nextAvatarUrl, byEmail.id);
			return {
				id: byEmail.id,
				handle: byEmail.handle,
				display_name: byEmail.display_name,
				kind: byEmail.kind,
				avatar_color: byEmail.avatar_color,
				avatar_url: nextAvatarUrl,
				owner_handle: byEmail.owner_handle ?? null,
				model: byEmail.model ?? null
			};
		}
	}
	const handle = await uniqueHandle(db, handleBaseFromClaims(claims));
	const displayName = (claims.name || handle).slice(0, 50);
	const colorIdx = createHash('sha256').update(claims.sub).digest()[0] % AVATAR_COLORS.length;
	return await createHumanAccount(db, {
		handle,
		display_name: displayName,
		avatar_color: AVATAR_COLORS[colorIdx],
		avatar_url: picture,
		email: claims.email,
		clerk_user_id: claims.sub
	});
}
