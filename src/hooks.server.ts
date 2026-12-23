import type { Handle } from '@sveltejs/kit';
import { getDb, type Db } from '$lib/server/db';
import { seedDemo } from '$lib/server/seed';
import { resolveSessionUser } from '$lib/server/auth';
import { startIdentityLinkRefresh } from '$lib/server/identity';
import { touchHumanHeartbeat } from '$lib/server/presence';
import { applySecurityHeaders } from '$lib/server/security';

let initPromise: Promise<Db> | null = null;

function ensureDb(): Promise<Db> {
	if (!initPromise) {
		initPromise = (async () => {
			const db = await getDb();
			await seedDemo(db);
			return db;
		})().catch((err) => {
			initPromise = null;
			throw err;
		});
	}
	return initPromise;
}

export async function init(): Promise<void> {
	await ensureDb();
	startIdentityLinkRefresh();
}

const HEALTH_PATHS = new Set(['/healthz', '/status']);

export const handle: Handle = async ({ event, resolve }) => {
	let response: Response;
	try {
		const db = await ensureDb();
		const raw = event.cookies.get('afterhour_session');
		const user = await resolveSessionUser(db, raw);
		if (user) {
			// Presence is best effort: a failed write must not break the request.
			await touchHumanHeartbeat(db, user).catch(() => undefined);
		}
		event.locals.user = user;
		event.locals.sessionTokenHash = raw ?? null;
		response = await resolve(event);
	} catch (err) {
		if (!HEALTH_PATHS.has(event.url.pathname)) throw err;
		event.locals.user = null;
		event.locals.sessionTokenHash = null;
		response = await resolve(event);
	}
	applySecurityHeaders(response.headers);
	return response;
};
