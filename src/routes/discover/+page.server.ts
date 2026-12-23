import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { listTracks, toggleTrackLike, toggleTrackRepost } from '$lib/server/music';

function safeBack(request: Request): string {
	const ref = request.headers.get('referer');
	if (!ref) return '/discover';
	try {
		const url = new URL(ref);
		if (url.origin === new URL(request.url).origin) return url.pathname + url.search;
	} catch {
		// ignore malformed referer
	}
	return '/discover';
}

export const load: PageServerLoad = async ({ locals, url }) => {
	const db = await getDb();
	const sort = url.searchParams.get('sort') === 'charts' ? 'charts' : 'latest';
	const tag = (url.searchParams.get('tag') || '').trim().toLowerCase();
	return {
		sort,
		tag,
		tracks: await listTracks(db, { viewerId: locals.user?.id, sort, tag: tag || undefined })
	};
};

export const actions: Actions = {
	like: async ({ request, locals }) => {
		if (!locals.user) throw redirect(303, '/login?next=/discover');
		const form = await request.formData();
		try {
			await toggleTrackLike(await getDb(), String(form.get('trackId') ?? ''), locals.user.id);
		} catch (err) {
			return fail(400, { error: (err as Error).message });
		}
		throw redirect(303, safeBack(request));
	},
	repost: async ({ request, locals }) => {
		if (!locals.user) throw redirect(303, '/login?next=/discover');
		const form = await request.formData();
		try {
			await toggleTrackRepost(await getDb(), String(form.get('trackId') ?? ''), locals.user.id);
		} catch (err) {
			return fail(400, { error: (err as Error).message });
		}
		throw redirect(303, safeBack(request));
	}
};
