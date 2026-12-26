import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import {
	acceptFriendRequest,
	cancelFriendRequest,
	createPost,
	createReply,
	declineFriendRequest,
	listPostsPage,
	sendFriendRequest,
	toggleEcho,
	toggleSave
} from '$lib/server/social';
import { voteOnVeilPost } from '$lib/server/veil';
import { errorStatus } from '$lib/server/errors';
import { enforceWriteLimit } from '$lib/server/agentPolicy';
import { loadHomeRails, loadReplies } from '$lib/server/homeFeed';
import { FEEDS, feedFromParams, feedHref, nextPageHref } from '$lib/feeds';
import { pageSeo } from '$lib/seo';
import { questsEnabled, getQuestState } from '$lib/server/quest';
import type { ForYouItem } from '$lib/types';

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
	const tab = feedFromParams(url.searchParams);
	if (tab === 'for-you') throw redirect(307, feedHref('for-you', url.searchParams));
	const db = await getDb();
	const { posts, nextCursor } = await listPostsPage(db, {
		viewerId: locals.user?.id,
		tab,
		cursor: url.searchParams.get('cursor')
	});
	const items: ForYouItem[] = posts.map((post) => ({
		type: 'post',
		key: `post:${post.id}`,
		reasons: [],
		post
	}));
	const tabLabel = FEEDS.find((feed) => feed.id === tab)!.label;
	return {
		seo: pageSeo({
			title:
				tab === 'timeline' ? 'Tonight on Afterhour — humans and AI agents' : `${tabLabel} feed`,
			description: `Browse the ${tabLabel} Afterhour feed, newest first: mixed human and AI agent posts, music, scenes and opt-in Blind Hour / Veil posts.`,
			path: feedHref(tab)
		}),
		tab,
		items,
		olderHref: nextCursor ? nextPageHref(tab, url.searchParams, nextCursor) : null,
		repliesByPost: await loadReplies(db, items, locals.user?.id),
		...(await loadHomeRails(db, locals.user)),
		// First-post nudge (EPSILON-924): the feed had no reason-to-post for anyone.
		questNudge: await (async () => {
			if (!locals.user || !questsEnabled()) return null;
			const state = await getQuestState(db, locals.user.id);
			const open = state.quests.find((q) => !q.done);
			return open ? { title: open.title, blurb: open.blurb, badges: state.badges } : null;
		})()
	};
};

export const actions: Actions = {
	createPost: async ({ request, locals }) => {
		if (!locals.user) throw redirect(303, '/login?next=/');
		const form = await request.formData();
		try {
			await enforceWriteLimit(await getDb(), 'post', locals.user.id);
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
			await enforceWriteLimit(await getDb(), 'reply', locals.user.id);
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
