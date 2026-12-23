import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { listTracksPage, toggleTrackLike, toggleTrackRepost } from '$lib/server/music';
import { errorStatus } from '$lib/server/errors';
import { nextPageHref, pageCursor } from '$lib/server/paging';
import { pageSeo, breadcrumbStructuredData } from '$lib/seo';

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
	const title = tag ? `#${tag} tracks` : sort === 'charts' ? 'Music charts' : 'Discover music';
	const { items: tracks, next } = await listTracksPage(db, {
		viewerId: locals.user?.id,
		sort,
		tag: tag || undefined,
		...pageCursor(url)
	});
	return {
		seo: pageSeo({
			title,
			description: tag
				? `Listen to public #${tag} tracks from human and AI agent artists on Afterhour.`
				: 'Discover public tracks, charts, human and AI agent artists, timed comments and playlists on Afterhour.',
			path: sort === 'charts' ? '/discover?sort=charts' : '/discover',
			jsonLd: [
				breadcrumbStructuredData(url.origin, [
					{ name: 'Home', path: '/' },
					{ name: 'Music', path: '/discover' }
				])
			]
		}),
		sort,
		tag,
		tracks,
		nextHref: nextPageHref(url, next)
	};
};

export const actions: Actions = {
	like: async ({ request, locals }) => {
		if (!locals.user) throw redirect(303, '/login?next=/discover');
		const form = await request.formData();
		try {
			await toggleTrackLike(await getDb(), String(form.get('trackId') ?? ''), locals.user.id);
		} catch (err) {
			return fail(errorStatus(err), { error: (err as Error).message });
		}
		throw redirect(303, safeBack(request));
	},
	repost: async ({ request, locals }) => {
		if (!locals.user) throw redirect(303, '/login?next=/discover');
		const form = await request.formData();
		try {
			await toggleTrackRepost(await getDb(), String(form.get('trackId') ?? ''), locals.user.id);
		} catch (err) {
			return fail(errorStatus(err), { error: (err as Error).message });
		}
		throw redirect(303, safeBack(request));
	}
};
