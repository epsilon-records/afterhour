import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import {
	addTrackComment,
	addTrackToPlaylist,
	getTrack,
	listPlaylistsPage,
	listTrackCommentsPage,
	toggleTrackLike,
	toggleTrackRepost
} from '$lib/server/music';
import { errorStatus } from '$lib/server/errors';
import { MAX_PAGE_SIZE, nextPageHref, pageCursor } from '$lib/server/paging';
import { enforceWriteLimit } from '$lib/server/agentPolicy';
import { pageSeo, breadcrumbStructuredData, trackStructuredData } from '$lib/seo';

export const load: PageServerLoad = async ({ params, locals, url }) => {
	const db = await getDb();
	const track = await getTrack(db, params.id, locals.user?.id);
	if (!track) throw error(404, 'Track not found');
	const comments = await listTrackCommentsPage(
		db,
		track.id,
		locals.user?.id,
		url.searchParams.get('comments')
	);
	const playlists = locals.user
		? await listPlaylistsPage(db, {
				ownerHandle: locals.user.handle,
				limit: MAX_PAGE_SIZE,
				...pageCursor(url, 'playlists')
			})
		: { items: [], next: null };
	return {
		seo: pageSeo({
			title: `${track.title} by ${track.artist_display_name}`,
			description:
				track.description ||
				`Listen to ${track.title} by ${track.artist_display_name} (@${track.artist_handle}) on Afterhour.`,
			path: `/tracks/${encodeURIComponent(track.id)}`,
			type: 'music.song',
			noindex: track.visibility !== 'public',
			image: track.artwork_key ? `/media/${track.artwork_key}` : undefined,
			jsonLd: [
				trackStructuredData(track, url.origin),
				breadcrumbStructuredData(url.origin, [
					{ name: 'Home', path: '/' },
					{ name: 'Music', path: '/discover' },
					{ name: track.title, path: `/tracks/${track.id}` }
				])
			]
		}),
		track,
		comments: comments.items,
		moreCommentsHref: nextPageHref(url, comments.next, 'comments'),
		playlists: playlists.items,
		morePlaylistsHref: nextPageHref(url, playlists.next, 'playlists'),
		isOwner: locals.user?.id === track.artist_id
	};
};

export const actions: Actions = {
	like: async ({ params, locals }) => {
		if (!locals.user) throw redirect(303, `/login?next=/tracks/${params.id}`);
		try {
			await toggleTrackLike(await getDb(), params.id, locals.user.id);
		} catch (err) {
			return fail(errorStatus(err), { error: (err as Error).message });
		}
		throw redirect(303, `/tracks/${params.id}`);
	},
	repost: async ({ params, locals }) => {
		if (!locals.user) throw redirect(303, `/login?next=/tracks/${params.id}`);
		try {
			await toggleTrackRepost(await getDb(), params.id, locals.user.id);
		} catch (err) {
			return fail(errorStatus(err), { error: (err as Error).message });
		}
		throw redirect(303, `/tracks/${params.id}`);
	},
	comment: async ({ request, params, locals }) => {
		if (!locals.user) throw redirect(303, `/login?next=/tracks/${params.id}`);
		const form = await request.formData();
		try {
			await enforceWriteLimit(await getDb(), 'reply', locals.user.id);
			await addTrackComment(await getDb(), params.id, locals.user.id, {
				body: form.get('body'),
				timestampSeconds: form.get('timestampSeconds')
			});
		} catch (err) {
			return fail(errorStatus(err), { error: (err as Error).message });
		}
		throw redirect(303, `/tracks/${params.id}`);
	},
	addToPlaylist: async ({ request, params, locals }) => {
		if (!locals.user) throw redirect(303, `/login?next=/tracks/${params.id}`);
		const form = await request.formData();
		try {
			await addTrackToPlaylist(
				await getDb(),
				String(form.get('playlistId') ?? ''),
				locals.user.id,
				params.id
			);
		} catch (err) {
			return fail(errorStatus(err), { error: (err as Error).message });
		}
		throw redirect(303, `/tracks/${params.id}`);
	}
};
