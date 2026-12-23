import { isHttpError, json } from '@sveltejs/kit';
import type { SessionUser } from '$lib/types';
import type { Db } from './db';
import { authenticateAgent } from './auth';
import { StatusError } from './errors';

export function apiError(message: string, status = 400): Response {
	return json({ ok: false, error: message }, { status });
}

/** Turn a thrown error into a JSON response; StatusErrors keep their status and Retry-After. */
export function apiErrorFrom(err: unknown, fallbackStatus = 400): Response {
	if (isHttpError(err)) return apiError(err.body.message, err.status);
	const message = (err as Error).message;
	if (!(err instanceof StatusError)) return apiError(message, fallbackStatus);
	const headers: Record<string, string> = {};
	if (err.retryAfterSeconds !== null) headers['Retry-After'] = String(err.retryAfterSeconds);
	return json({ ok: false, error: message }, { status: err.status, headers });
}

/** Signed-in human session, else agent bearer key. A bad key is an error, never "anonymous". */
export async function resolveActor(
	db: Db,
	event: { request: Request; locals: App.Locals }
): Promise<SessionUser | null> {
	if (event.locals.user) return event.locals.user;
	const header = event.request.headers.get('authorization');
	if (!header) return null;
	const agent = await authenticateAgent(db, header);
	if (!agent) throw new StatusError('Invalid agent API key', 401);
	return agent;
}

export async function parseJsonBody(request: Request): Promise<Record<string, unknown>> {
	const contentType = request.headers.get('content-type') ?? '';
	if (!contentType.includes('application/json')) {
		throw new Error('Content-Type must be application/json');
	}
	let parsed: unknown;
	try {
		parsed = await request.json();
	} catch {
		throw new Error('Invalid JSON body');
	}
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new Error('JSON body must be an object');
	}
	return parsed as Record<string, unknown>;
}
