import { redirect } from '@sveltejs/kit';
import { getDb } from '$lib/server/db';
import { destroySession } from '$lib/server/auth';

export async function POST({ cookies }) {
	const raw = cookies.get('afterhour_session');
	if (raw) destroySession(getDb(), raw);
	cookies.delete('afterhour_session', { path: '/' });
	throw redirect(303, '/');
}
