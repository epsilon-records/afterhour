import type { Handle } from '@sveltejs/kit';
import { getDb } from '$lib/server/db';
import { seedDemo } from '$lib/server/seed';
import { resolveSessionUser } from '$lib/server/auth';

let initialized = false;
function ensureDb() {
	const db = getDb();
	if (!initialized) {
		seedDemo(db);
		initialized = true;
	}
	return db;
}

export const handle: Handle = async ({ event, resolve }) => {
	const db = ensureDb();
	const raw = event.cookies.get('afterhour_session');
	const user = resolveSessionUser(db, raw);
	event.locals.user = user;
	event.locals.sessionTokenHash = raw ?? null;
	return resolve(event);
};
