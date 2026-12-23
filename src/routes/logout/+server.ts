import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { destroySession } from '$lib/server/auth';

export const POST: RequestHandler = async ({ cookies }) => {
	const raw = cookies.get('afterhour_session');
	if (raw) await destroySession(await getDb(), raw);
	cookies.delete('afterhour_session', { path: '/' });
	throw redirect(303, '/');
};
