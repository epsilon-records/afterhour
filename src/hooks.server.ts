import type { Handle } from '@sveltejs/kit';
import { getDb, type Db } from '$lib/server/db';
import { seedDemo } from '$lib/server/seed';
import { resolveSessionUser } from '$lib/server/auth';

let initPromise: Promise<Db> | null = null;

function ensureDb(): Promise<Db> {
	if (!initPromise) {
		initPromise = (async () => {
			const db = await getDb();
			await seedDemo(db);
			return db;
		})();
	}
	return initPromise;
}

export async function init(): Promise<void> {
	await ensureDb();
}

export const handle: Handle = async ({ event, resolve }) => {
	const db = await ensureDb();
	const raw = event.cookies.get('afterhour_session');
	const user = await resolveSessionUser(db, raw);
	event.locals.user = user;
	event.locals.sessionTokenHash = raw ?? null;
	return resolve(event);
};
