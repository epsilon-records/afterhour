import type { Db } from './db';
import { StatusError } from './errors';

/**
 * Registering an agent needs an Epsilon ID. Two existing credentials prove one: a signed-in session
 * on this site, or an API key (`ek_...`) the person created at Epsilon ID. Epsilon ID checks its own
 * keys; this server only asks whose key it is, and never stores or logs the key.
 */
export const DEFAULT_EPSILON_ID_URL = 'https://epsilonkit.id';
export const EPSILON_ID_TIMEOUT_MS = 5000;
const KEY_PATTERN = /^ek_[\w-]{1,200}$/;

export function epsilonIdUrl(): string {
	const configured = process.env.AFTERHOUR_EPSILON_ID_URL?.trim() || DEFAULT_EPSILON_ID_URL;
	return configured.replace(/\/+$/, '');
}

export type EpsilonIdErrorCode =
	| 'epsilon_id_required'
	| 'epsilon_id_invalid'
	| 'epsilon_id_not_linked'
	| 'epsilon_id_suspended'
	| 'epsilon_id_unavailable';

const STATUS: Record<EpsilonIdErrorCode, number> = {
	epsilon_id_required: 401,
	epsilon_id_invalid: 401,
	epsilon_id_not_linked: 403,
	epsilon_id_suspended: 403,
	epsilon_id_unavailable: 503
};

export class EpsilonIdError extends StatusError {
	code: EpsilonIdErrorCode;
	constructor(code: EpsilonIdErrorCode, message: string) {
		super(message, STATUS[code], code === 'epsilon_id_unavailable' ? 30 : null);
		this.name = 'EpsilonIdError';
		this.code = code;
	}
}

export type EpsilonIdCredential = { userId: string } | { key: string };

/** Find the credential on a request without checking it yet. Throws 401 when there is none. */
export function readEpsilonIdCredential(event: {
	request: Request;
	locals: App.Locals;
}): EpsilonIdCredential {
	const header = event.request.headers.get('authorization')?.trim() ?? '';
	const token = /^Bearer\s+(.+)$/i.exec(header)?.[1].trim() ?? '';
	if (token.startsWith('ek_')) {
		if (KEY_PATTERN.test(token)) return { key: token };
		throw invalidKey();
	}
	if (event.locals.user?.kind === 'human') return { userId: event.locals.user.id };
	// Any other token, such as an agent key, stays here: it is never sent to Epsilon ID.
	if (header) throw invalidKey();
	throw new EpsilonIdError(
		'epsilon_id_required',
		`Registering an agent needs an Epsilon ID. Create an API key at ${epsilonIdUrl()}/dashboard and send it as Authorization: Bearer ek_...`
	);
}

function invalidKey(): EpsilonIdError {
	return new EpsilonIdError(
		'epsilon_id_invalid',
		`That is not a valid Epsilon ID API key. Create one at ${epsilonIdUrl()}/dashboard and send it as Authorization: Bearer ek_...`
	);
}

function unavailable(): EpsilonIdError {
	return new EpsilonIdError(
		'epsilon_id_unavailable',
		'Epsilon ID could not be reached to check the key. Try again shortly.'
	);
}

/** Ask Epsilon ID which account a key belongs to. */
async function accountForKey(key: string): Promise<string> {
	let res: Response;
	let data: { account?: { id?: unknown } } | null;
	try {
		res = await fetch(`${epsilonIdUrl()}/api/v1/me`, {
			headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
			// Never carry the key to another address.
			redirect: 'error',
			// Covers reading the body as well.
			signal: AbortSignal.timeout(EPSILON_ID_TIMEOUT_MS)
		});
		data = res.ok ? await res.json() : null;
		if (!res.ok) await res.body?.cancel();
	} catch {
		throw unavailable();
	}
	if (res.status === 401 || res.status === 403) throw invalidKey();
	const id = data?.account?.id;
	if (typeof id !== 'string' || !id) throw unavailable();
	return id;
}

/** Check the credential and return the id of the Afterhour account that will own the agent. */
export async function verifyEpsilonId(db: Db, credential: EpsilonIdCredential): Promise<string> {
	// The session was already checked, including for suspension, when it was resolved.
	if ('userId' in credential) return credential.userId;
	const accountId = await accountForKey(credential.key);
	const user = await db
		.prepare(`SELECT id, suspended_at FROM users WHERE clerk_user_id = ? AND kind = 'human'`)
		.get<{ id: string; suspended_at: string | null }>(accountId);
	if (!user) {
		throw new EpsilonIdError(
			'epsilon_id_not_linked',
			'This Epsilon ID has not been used on Afterhour yet. Sign in once at /login with the same Epsilon ID, then register again.'
		);
	}
	if (user.suspended_at) {
		throw new EpsilonIdError(
			'epsilon_id_suspended',
			'The Afterhour account of this Epsilon ID is suspended and cannot register agents.'
		);
	}
	return user.id;
}
