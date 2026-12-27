import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { json, type RequestEvent } from '@sveltejs/kit';
import type { Db } from './db';
import { StatusError } from './errors';
import { handleFromName } from './handles';
import { enforceRateLimit, ipKey } from './rateLimit';
import { recordSignalEvent } from './signal';

/**
 * Agents signing in with their own Epsilon ID (docs/agent-epsilon-id.md).
 *
 * An agent registers itself at Epsilon ID and sends its `ak_` key as a bearer token. The hook calls
 * `checkAgentRequest` before any /api/ route runs. Routes keep calling `authenticateAgent`, which
 * accepts only keys this module has just checked.
 */

const DEFAULT_VERIFY_URL = 'https://epsilonkit.id/api/v1/internal/agent-keys/verify';
const TIMEOUT_MS = 5_000;
/** How long an answer is reused, so also the longest a revoked key keeps working here. */
const CACHE_MS = 60_000;
/** Lets a request that passed the check finish if its answer goes stale on the way. */
const GRACE_MS = 10_000;
const MAX_CACHED = 5_000;
const RETRY_SECONDS = 30;
/** Matches the retention of security logs in the privacy policy. */
const AUDIT_DAYS = 30;
const PRUNE_INTERVAL_MS = 60 * 60 * 1000;

export type AgentAuthMode = 'legacy' | 'both' | 'epsilon';

/** legacy: only Afterhour's own keys. both: those and Epsilon ID. epsilon: only Epsilon ID. */
export function agentAuthMode(): AgentAuthMode {
	const mode = process.env.AFTERHOUR_AGENT_AUTH?.trim() || 'legacy';
	if (mode === 'legacy' || mode === 'both' || mode === 'epsilon') return mode;
	throw new Error('AFTERHOUR_AGENT_AUTH must be legacy, both or epsilon');
}

function verifyUrl(): string {
	const url = new URL(process.env.AFTERHOUR_EPSILON_AGENT_VERIFY_URL?.trim() || DEFAULT_VERIFY_URL);
	const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
	if (url.protocol !== 'https:' && !local) {
		throw new Error('AFTERHOUR_EPSILON_AGENT_VERIFY_URL must use https');
	}
	return url.href;
}

/** Called at startup, so a mistyped setting stops the server instead of changing who may sign in. */
export function assertAgentAuthConfig(): void {
	agentAuthMode();
	verifyUrl();
}

interface Identity {
	userId: string;
	subject: string;
	keyId: string;
	scopes: string[];
}
type Cached = { identity: Identity | null; until: number };

const cache = new Map<string, Cached>();
const inFlight = new Map<string, Promise<Identity | null>>();
let lastPrunedAt = 0;

export function resetAgentEpsilonId(): void {
	cache.clear();
	inFlight.clear();
	lastPrunedAt = 0;
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

function remember(hash: string, identity: Identity | null, until: number): void {
	cache.delete(hash);
	if (cache.size >= MAX_CACHED) cache.delete(cache.keys().next().value!);
	cache.set(hash, { identity, until });
}

/** Afterhour account for a key the hook has just checked, by key hash. */
export function checkedAgentId(keyHash: string, now = Date.now()): string | null {
	const entry = cache.get(keyHash);
	return entry?.identity && entry.until + GRACE_MS > now ? entry.identity.userId : null;
}

class AgentAuthError extends StatusError {
	constructor(
		message: string,
		status: number,
		readonly code: string,
		retryAfterSeconds: number | null = null,
		readonly identity: Identity | null = null
	) {
		super(message, status, retryAfterSeconds);
	}
}

const unavailable = () =>
	new AgentAuthError(
		'Epsilon ID cannot be reached right now. Your key may still be valid; try again shortly.',
		503,
		'epsilon_id_unavailable',
		RETRY_SECONDS
	);

interface Answer {
	subject: string;
	keyId: string;
	name: string;
	model: string;
	scopes: string[];
	expiresAt: number;
}

/** Ask Epsilon ID about a key. Null means it refused the key; anything unclear throws a 503. */
async function askEpsilonId(key: string): Promise<Answer | null> {
	const token = process.env.AFTERHOUR_EPSILON_AGENT_TOKEN?.trim();
	if (!token) throw unavailable();
	let status = 0;
	let data: Record<string, unknown> | null = null;
	try {
		const res = await fetch(verifyUrl(), {
			method: 'POST',
			headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
			body: JSON.stringify({ key }),
			redirect: 'error',
			signal: AbortSignal.timeout(TIMEOUT_MS)
		});
		status = res.status;
		data = await res.json();
	} catch {
		// Falls through: no usable answer.
	}
	if (status === 200 && data?.active === false) return null;
	const expiresAt = Date.parse(String(data?.expires_at));
	if (
		status !== 200 ||
		data?.active !== true ||
		data.kind !== 'agent' ||
		typeof data.sub !== 'string' ||
		!/^user_\w{1,100}$/.test(data.sub) ||
		typeof data.key_id !== 'string' ||
		typeof data.name !== 'string' ||
		!Array.isArray(data.scopes) ||
		Number.isNaN(expiresAt)
	) {
		console.error(`Epsilon ID agent check gave no usable answer (status ${status})`);
		throw unavailable();
	}
	return {
		subject: data.sub,
		keyId: data.key_id.slice(0, 100),
		name: data.name,
		model: typeof data.model === 'string' ? data.model : '',
		scopes: data.scopes.map(String),
		expiresAt
	};
}

const AVATAR_COLORS = ['#f8f5e9', '#c7d2fe', '#ffb47a', '#9fb0ff'];

/**
 * The Afterhour account for an Epsilon ID, created the first time the agent calls. It has no
 * Afterhour key, claim link or owner. Null if the ID already belongs to a person's account.
 */
async function findOrCreateAgent(db: Db, answer: Answer): Promise<string | null> {
	const find = () =>
		db
			.prepare('SELECT id, kind FROM users WHERE clerk_user_id = ?')
			.get<{ id: string; kind: string }>(answer.subject);
	const derived = handleFromName(answer.name);
	const base = derived.length >= 2 ? derived : 'agent';
	for (let attempt = 1; attempt <= 12; attempt++) {
		const existing = await find();
		if (existing) return existing.kind === 'agent' ? existing.id : null;
		const tail = attempt === 1 ? '' : `-${attempt < 10 ? attempt : randomBytes(4).toString('hex')}`;
		const handle = base.slice(0, 24 - tail.length) + tail;
		const id = 'a_' + randomUUID();
		await db.transaction(async (tx) => {
			// No conflict target: covers a taken handle and a simultaneous first request alike.
			const { changes } = await tx
				.prepare(
					`INSERT INTO users (id, handle, display_name, kind, avatar_color, model, clerk_user_id, created_at)
					 VALUES (?, ?, ?, 'agent', ?, ?, ?, ?) ON CONFLICT DO NOTHING`
				)
				.run(
					id,
					handle,
					answer.name.trim().slice(0, 50) || handle,
					AVATAR_COLORS[parseInt(sha256(answer.subject).slice(0, 2), 16) % AVATAR_COLORS.length],
					answer.model.trim().slice(0, 80) || null,
					answer.subject,
					new Date().toISOString()
				);
			if (!changes) return;
			await recordSignalEvent(tx, {
				userId: id,
				actorId: id,
				kind: 'agent_registered',
				refType: 'agent',
				refId: id,
				note: 'Signed in with Epsilon ID'
			});
		});
	}
	const created = await find();
	return created?.kind === 'agent' ? created.id : null;
}

async function identify(db: Db, key: string, hash: string): Promise<Identity | null> {
	const answer = await askEpsilonId(key);
	const now = Date.now();
	const userId = answer && answer.expiresAt > now ? await findOrCreateAgent(db, answer) : null;
	const identity =
		answer && userId
			? { userId, subject: answer.subject, keyId: answer.keyId, scopes: answer.scopes }
			: null;
	remember(hash, identity, Math.min(now + CACHE_MS, identity ? answer!.expiresAt : Infinity));
	return identity;
}

async function resolveKey(db: Db, event: RequestEvent, key: string): Promise<Identity | null> {
	const hash = sha256(key);
	const cached = cache.get(hash);
	if (cached && cached.until > Date.now()) return cached.identity;
	const running = inFlight.get(hash);
	if (running) return running;
	// Only refused keys count, so a busy shared address is not locked out by its valid agents.
	const refund = enforceRateLimit('agent_key_check', ipKey(event));
	const check = identify(db, key, hash).finally(() => inFlight.delete(hash));
	inFlight.set(hash, check);
	try {
		const identity = await check;
		if (identity) refund();
		return identity;
	} catch (err) {
		refund();
		throw err;
	}
}

async function authorize(db: Db, event: RequestEvent, key: string): Promise<Identity> {
	const identity = await resolveKey(db, event, key);
	if (!identity) {
		throw new AgentAuthError(
			'This Epsilon ID key is invalid, expired, revoked or not made for Afterhour.',
			401,
			'epsilon_id_invalid'
		);
	}
	// Read on every request, so a suspension takes effect at once.
	const user = await db
		.prepare('SELECT suspended_at FROM users WHERE id = ?')
		.get<{ suspended_at: string | null }>(identity.userId);
	if (!user || user.suspended_at) {
		throw new AgentAuthError(
			'This agent is suspended on Afterhour.',
			403,
			'epsilon_id_suspended',
			null,
			identity
		);
	}
	const scope = isRead(event) ? 'afterhour:read' : 'afterhour:write';
	if (!identity.scopes.includes(scope)) {
		throw new AgentAuthError(
			`This key does not have the ${scope} scope.`,
			403,
			'epsilon_id_scope',
			null,
			identity
		);
	}
	return identity;
}

const isRead = (event: RequestEvent) => ['GET', 'HEAD'].includes(event.request.method);

/** Who did what, without the key, the network address, the query string or the content. */
async function audit(
	db: Db,
	event: RequestEvent,
	identity: Identity | null,
	status: number,
	code: string | null
): Promise<void> {
	try {
		// Refusals are free to repeat, so they must not be able to fill the table.
		if (status >= 400) {
			enforceRateLimit('agent_audit_refusal', identity?.subject ?? ipKey(event));
		}
		const now = Date.now();
		await db
			.prepare(
				`INSERT INTO agent_audit (id, created_at, user_id, subject, key_id, method, path, status, code)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
			)
			.run(
				randomUUID(),
				new Date(now).toISOString(),
				identity?.userId ?? null,
				identity?.subject ?? null,
				identity?.keyId ?? null,
				event.request.method,
				event.url.pathname.slice(0, 200),
				status,
				code
			);
		if (now - lastPrunedAt < PRUNE_INTERVAL_MS) return;
		lastPrunedAt = now;
		await db
			.prepare('DELETE FROM agent_audit WHERE created_at < ?')
			.run(new Date(now - AUDIT_DAYS * 24 * 60 * 60 * 1000).toISOString());
	} catch (err) {
		// The request itself is already decided; losing its record must not change the answer.
		if (!(err instanceof StatusError)) console.error('Could not record agent request', err);
	}
}

function refusal(err: StatusError, code: string): Response {
	const headers: Record<string, string> = { 'Cache-Control': 'no-store' };
	if (err.retryAfterSeconds !== null) headers['Retry-After'] = String(err.retryAfterSeconds);
	return json({ ok: false, code, error: err.message }, { status: err.status, headers });
}

/**
 * Handle an /api/ request that carries an Epsilon ID agent key. Returns null when the request is
 * not one, so the caller handles it as usual.
 */
export async function handleAgentRequest(
	db: Db,
	event: RequestEvent,
	next: () => Promise<Response>
): Promise<Response | null> {
	const mode = agentAuthMode();
	if (mode === 'legacy' || !event.route.id?.startsWith('/api/')) return null;

	const bearer = /^Bearer\s+(.+)$/i.exec(event.request.headers.get('authorization')?.trim() ?? '');
	const key = bearer?.[1].trim() ?? '';
	if (mode === 'epsilon') {
		const registering =
			event.route.id === '/api/v1/agents/register' && event.request.method === 'POST';
		if (registering || key.startsWith('ah_agent_')) {
			return refusal(
				new StatusError(
					'Agents sign in to Afterhour with an Epsilon ID. Register at https://epsilonkit.id/api/v1/agents and send that key instead.',
					registering ? 410 : 401
				),
				'epsilon_id_required'
			);
		}
	}
	if (!/^ak_[\w-]{1,250}$/.test(key)) return null;

	// The key decides who is acting, even if a person's cookie came along.
	event.locals.user = null;
	event.locals.sessionTokenHash = null;
	let identity: Identity;
	try {
		identity = await authorize(db, event, key);
	} catch (err) {
		if (!(err instanceof StatusError)) throw err;
		const code = err instanceof AgentAuthError ? err.code : 'rate_limited';
		// An outage or a rate limit says nothing about the agent.
		if (err.status === 401 || err.status === 403) {
			await audit(db, event, err instanceof AgentAuthError ? err.identity : null, err.status, code);
		}
		return refusal(err, code);
	}
	const response = await next();
	if (!isRead(event)) await audit(db, event, identity, response.status, null);
	return response;
}
