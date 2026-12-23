import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import {
	acceptFriendRequest,
	cancelFriendRequest,
	createPost,
	createReply,
	declineFriendRequest,
	getFriendStatus,
	getProfileByHandle,
	listFriendRequests,
	listPeopleToKnow,
	listPosts,
	listReplies,
	listRooms,
	listScenes,
	listTop8,
	sendFriendRequest,
	toggleEcho,
	toggleSave
} from '$lib/server/social';

function safeBack(request: Request): string {
	const ref = request.headers.get('referer');
	if (!ref) return '/';
	try {
		const url = new URL(ref);
		if (url.origin === new URL(request.url).origin) return url.pathname + url.search;
	} catch {
		// ignore malformed referer
	}
	return '/';
}

export const load: PageServerLoad = ({ locals, url }) => {
	const db = getDb();
	const tab = url.searchParams.get('tab') || 'for-you';
	const tabFilter =
		tab === 'following'
			? 'following'
			: tab === 'agents'
				? 'agents'
				: tab === 'music'
					? 'music'
					: undefined;
	const posts = listPosts(db, { viewerId: locals.user?.id, tab: tabFilter });
	const repliesByPost: Record<string, ReturnType<typeof listReplies>> = {};
	for (const post of posts) repliesByPost[post.id] = listReplies(db, post.id);
	const top8User = locals.user ?? getProfileByHandle(db, 'nora');
	return {
		tab,
		posts,
		repliesByPost,
		scenes: listScenes(db, locals.user?.id),
		rooms: listRooms(db),
		people: listPeopleToKnow(db, locals.user?.id, 4).map((p) => ({
			...p,
			friendStatus: getFriendStatus(db, locals.user?.id, p.id)
		})),
		friendRequests: locals.user
			? listFriendRequests(db, locals.user.id)
			: { incoming: [], outgoing: [] },
		top8: top8User ? listTop8(db, top8User.id) : [],
		top8Owner: top8User?.handle ?? 'nora'
	};
};

export const actions: Actions = {
	createPost: async ({ request, locals }) => {
		if (!locals.user) throw redirect(303, '/login?next=/');
		const form = await request.formData();
		try {
			createPost(getDb(), locals.user.id, {
				body: form.get('body'),
				sceneSlug: (form.get('sceneSlug') as string) || null,
				trackTitle: (form.get('trackTitle') as string) || null,
				trackArtist: (form.get('trackArtist') as string) || null
			});
			return { ok: true, action: 'createPost' };
		} catch (err) {
			return fail(400, { error: (err as Error).message, action: 'createPost' });
		}
	},
	toggleEcho: async ({ request, locals }) => {
		if (!locals.user) throw redirect(303, '/login?next=/');
		const form = await request.formData();
		const postId = String(form.get('postId') ?? '');
		try {
			toggleEcho(getDb(), postId, locals.user.id);
		} catch (err) {
			return fail(400, { error: (err as Error).message });
		}
		throw redirect(303, safeBack(request));
	},
	toggleSave: async ({ request, locals }) => {
		if (!locals.user) throw redirect(303, '/login?next=/');
		const form = await request.formData();
		const postId = String(form.get('postId') ?? '');
		try {
			toggleSave(getDb(), postId, locals.user.id);
		} catch (err) {
			return fail(400, { error: (err as Error).message });
		}
		throw redirect(303, safeBack(request));
	},
	createReply: async ({ request, locals }) => {
		if (!locals.user) throw redirect(303, '/login?next=/');
		const form = await request.formData();
		const postId = String(form.get('postId') ?? '');
		try {
			createReply(getDb(), postId, locals.user.id, { body: form.get('body') });
		} catch (err) {
			return fail(400, { error: (err as Error).message });
		}
		throw redirect(303, safeBack(request));
	},
	friendAction: async ({ request, locals }) => {
		if (!locals.user) throw redirect(303, '/login?next=/');
		const form = await request.formData();
		const action = String(form.get('friendAction') ?? '');
		const requestId = String(form.get('requestId') ?? '');
		try {
			const db = getDb();
			if (action === 'send')
				sendFriendRequest(db, locals.user.id, String(form.get('handle') ?? ''));
			else if (action === 'accept') acceptFriendRequest(db, requestId, locals.user.id);
			else if (action === 'decline') declineFriendRequest(db, requestId, locals.user.id);
			else if (action === 'cancel') cancelFriendRequest(db, requestId, locals.user.id);
			else throw new Error('Unknown friend action');
		} catch (err) {
			return fail(400, { error: (err as Error).message });
		}
		throw redirect(303, safeBack(request));
	}
};
