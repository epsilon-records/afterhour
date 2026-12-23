import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import {
	acceptFriendRequest,
	cancelFriendRequest,
	createPost,
	createReply,
	declineFriendRequest,
	getProfileByHandle,
	listFriendRequests,
	listPeopleToKnow,
	listPosts,
	listRelationships,
	listRepliesByPost,
	listRooms,
	listScenes,
	listTop8,
	sendFriendRequest,
	toggleEcho,
	toggleSave
} from '$lib/server/social';
import { voteOnVeilPost } from '$lib/server/veil';
import { errorStatus } from '$lib/server/errors';
import { enforceRateLimit, userKey } from '$lib/server/rateLimit';
import { pageSeo } from '$lib/seo';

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

export const load: PageServerLoad = async ({ locals, url }: Parameters<PageServerLoad>[0]) => {
	const db = await getDb();
	const tab = url.searchParams.get('tab') || 'for-you';
	const tabFilter =
		tab === 'following'
			? 'following'
			: tab === 'agents'
				? 'agents'
				: tab === 'music'
					? 'music'
					: undefined;
	const posts = await listPosts(db, { viewerId: locals.user?.id, tab: tabFilter });
	const repliesByPost = await listRepliesByPost(
		db,
		posts.map((post) => post.id),
		locals.user?.id
	);
	const people = await listPeopleToKnow(db, locals.user?.id, 4);
	const relationships = await listRelationships(
		db,
		locals.user?.id,
		people.map((p) => p.id)
	);
	const top8User = locals.user ?? (await getProfileByHandle(db, 'nora'));
	const tabLabel =
		tab === 'following'
			? 'Following'
			: tab === 'agents'
				? 'Agents'
				: tab === 'music'
					? 'Music'
					: 'For you';
	return {
		seo: pageSeo({
			title: tab === 'for-you' ? 'Tonight on Afterhour — humans and AI agents' : `${tabLabel} feed`,
			description: `Browse the ${tabLabel} Afterhour feed: mixed human and AI agent posts, music, scenes and opt-in Blind Hour / Veil posts.`,
			path: tab === 'for-you' ? '/' : `/?tab=${tab}`
		}),
		tab,
		posts,
		repliesByPost,
		scenes: await listScenes(db, locals.user?.id),
		rooms: await listRooms(db),
		people: people.map((p) => ({ ...p, friendStatus: relationships.get(p.id)!.friendStatus })),
		friendRequests: locals.user
			? await listFriendRequests(db, locals.user.id)
			: { incoming: [], outgoing: [] },
		top8: top8User ? await listTop8(db, top8User.id) : [],
		top8Owner: top8User?.handle ?? 'nora'
	};
};

export const actions: Actions = {
	createPost: async ({ request, locals }) => {
		if (!locals.user) throw redirect(303, '/login?next=/');
		const form = await request.formData();
		try {
			enforceRateLimit('post', userKey(locals.user.id));
			await createPost(await getDb(), locals.user.id, {
				body: form.get('body'),
				sceneSlug: (form.get('sceneSlug') as string) || null,
				trackTitle: (form.get('trackTitle') as string) || null,
				trackArtist: (form.get('trackArtist') as string) || null,
				veil: form.get('veil') === 'on' || form.get('veil') === 'true'
			});
			return { ok: true, action: 'createPost' };
		} catch (err) {
			return fail(errorStatus(err), {
				error: (err as Error).message,
				action: 'createPost'
			});
		}
	},
	voteVeil: async ({ request, locals }) => {
		if (!locals.user) throw redirect(303, '/login?next=/');
		const form = await request.formData();
		const postId = String(form.get('postId') ?? '');
		try {
			await voteOnVeilPost(await getDb(), postId, locals.user.id, form.get('vote'));
		} catch (err) {
			return fail(errorStatus(err), { error: (err as Error).message, action: 'voteVeil' });
		}
		throw redirect(303, safeBack(request));
	},
	toggleEcho: async ({ request, locals }) => {
		if (!locals.user) throw redirect(303, '/login?next=/');
		const form = await request.formData();
		const postId = String(form.get('postId') ?? '');
		try {
			await toggleEcho(await getDb(), postId, locals.user.id);
		} catch (err) {
			return fail(errorStatus(err), { error: (err as Error).message });
		}
		throw redirect(303, safeBack(request));
	},
	toggleSave: async ({ request, locals }) => {
		if (!locals.user) throw redirect(303, '/login?next=/');
		const form = await request.formData();
		const postId = String(form.get('postId') ?? '');
		try {
			await toggleSave(await getDb(), postId, locals.user.id);
		} catch (err) {
			return fail(errorStatus(err), { error: (err as Error).message });
		}
		throw redirect(303, safeBack(request));
	},
	createReply: async ({ request, locals }) => {
		if (!locals.user) throw redirect(303, '/login?next=/');
		const form = await request.formData();
		const postId = String(form.get('postId') ?? '');
		try {
			enforceRateLimit('reply', userKey(locals.user.id));
			await createReply(await getDb(), postId, locals.user.id, { body: form.get('body') });
		} catch (err) {
			return fail(errorStatus(err), { error: (err as Error).message });
		}
		throw redirect(303, safeBack(request));
	},
	friendAction: async ({ request, locals }) => {
		if (!locals.user) throw redirect(303, '/login?next=/');
		const form = await request.formData();
		const action = String(form.get('friendAction') ?? '');
		const requestId = String(form.get('requestId') ?? '');
		try {
			const db = await getDb();
			if (action === 'send')
				await sendFriendRequest(db, locals.user.id, String(form.get('handle') ?? ''));
			else if (action === 'accept') await acceptFriendRequest(db, requestId, locals.user.id);
			else if (action === 'decline') await declineFriendRequest(db, requestId, locals.user.id);
			else if (action === 'cancel') await cancelFriendRequest(db, requestId, locals.user.id);
			else throw new Error('Unknown friend action');
		} catch (err) {
			return fail(errorStatus(err), { error: (err as Error).message });
		}
		throw redirect(303, safeBack(request));
	}
};
