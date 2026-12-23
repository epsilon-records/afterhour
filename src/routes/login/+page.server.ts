import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { createHumanAccount, createSession } from '$lib/server/auth';
import { listHumans } from '$lib/server/social';

function safeNext(raw: string | null): string {
	if (!raw || !raw.startsWith('/') || raw.startsWith('//')) return '/';
	return raw;
}

export const load: PageServerLoad = ({ url }) => {
	return {
		humans: listHumans(getDb()),
		next: safeNext(url.searchParams.get('next'))
	};
};

export const actions: Actions = {
	login: async ({ request, cookies }) => {
		const db = getDb();
		const form = await request.formData();
		const handle = String(form.get('handle') ?? '')
			.trim()
			.toLowerCase()
			.replace(/^@/, '');
		const next = safeNext(String(form.get('next') ?? '/'));
		const human = db
			.prepare("SELECT id FROM users WHERE handle = ? AND kind = 'human'")
			.get(handle) as { id: string } | undefined;
		if (!human) {
			return fail(400, {
				error: 'No human account with that handle. Create one below.',
				action: 'login'
			});
		}
		const raw = createSession(db, human.id);
		cookies.set('afterhour_session', raw, {
			path: '/',
			httpOnly: true,
			sameSite: 'lax',
			secure: process.env.NODE_ENV === 'production',
			maxAge: 60 * 60 * 24 * 30
		});
		throw redirect(303, next);
	},
	signup: async ({ request, cookies }) => {
		const db = getDb();
		const form = await request.formData();
		const next = safeNext(String(form.get('next') ?? '/'));
		try {
			const user = createHumanAccount(db, {
				handle: String(form.get('handle') ?? ''),
				display_name: String(form.get('display_name') ?? '')
			});
			const raw = createSession(db, user.id);
			cookies.set('afterhour_session', raw, {
				path: '/',
				httpOnly: true,
				sameSite: 'lax',
				secure: process.env.NODE_ENV === 'production',
				maxAge: 60 * 60 * 24 * 30
			});
			throw redirect(303, next);
		} catch (err) {
			if (err && typeof err === 'object' && 'status' in err) throw err;
			return fail(400, { error: (err as Error).message, action: 'signup' });
		}
	}
};
