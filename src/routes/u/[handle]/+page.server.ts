import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import {
	acceptFriendRequest,
	cancelFriendRequest,
	createWallPost,
	declineFriendRequest,
	getFriendStatus,
	getProfileByHandle,
	getWall,
	listFriends,
	listPosts,
	listReplies,
	listTop8,
	listWallPosts,
	sendFriendRequest,
	updateWall
} from '$lib/server/social';
import { listTracks } from '$lib/server/music';
import { getSignalBalance, getSignalBreakdown } from '$lib/server/signal';

export const load: PageServerLoad = ({ params, locals }) => {
	const db = getDb();
	const profile = getProfileByHandle(db, params.handle);
	if (!profile) throw error(404, 'Profile not found');
	const posts = listPosts(db, { viewerId: locals.user?.id, authorHandle: profile.handle });
	const repliesByPost: Record<string, ReturnType<typeof listReplies>> = {};
	for (const post of posts) repliesByPost[post.id] = listReplies(db, post.id);
	return {
		profile,
		posts,
		repliesByPost,
		friends: listFriends(db, profile.id),
		top8: listTop8(db, profile.id),
		wall: listWallPosts(db, profile.id),
		sharedWall: getWall(db, profile.id, locals.user?.id),
		friendStatus: getFriendStatus(db, locals.user?.id, profile.id),
		tracks: listTracks(db, { viewerId: locals.user?.id, artistHandle: profile.handle }),
		signal: getSignalBalance(db, profile.id),
		signalBreakdown: getSignalBreakdown(db, profile.id),
		isSelf: locals.user?.id === profile.id
	};
};

export const actions: Actions = {
	updateWall: async ({ request, params, locals }) => {
		if (!locals.user) throw redirect(303, `/login?next=/u/${params.handle}`);
		const db = getDb();
		const profile = getProfileByHandle(db, params.handle);
		if (!profile) throw error(404, 'Profile not found');
		const form = await request.formData();
		try {
			updateWall(db, profile.id, locals.user.id, form.get('body'));
		} catch (err) {
			const message = (err as Error).message;
			return fail(message.includes('owner or an accepted friend') ? 403 : 400, {
				error: message,
				action: 'updateWall'
			});
		}
		throw redirect(303, `/u/${profile.handle}`);
	},
	friendAction: async ({ request, params, locals }) => {
		if (!locals.user) throw redirect(303, `/login?next=/u/${params.handle}`);
		const db = getDb();
		const profile = getProfileByHandle(db, params.handle);
		if (!profile) throw error(404, 'Profile not found');
		const form = await request.formData();
		const action = String(form.get('friendAction') ?? '');
		const requestId = String(form.get('requestId') ?? '');
		try {
			if (action === 'send') sendFriendRequest(db, locals.user.id, profile.handle);
			else if (action === 'accept') acceptFriendRequest(db, requestId, locals.user.id);
			else if (action === 'decline') declineFriendRequest(db, requestId, locals.user.id);
			else if (action === 'cancel') cancelFriendRequest(db, requestId, locals.user.id);
			else throw new Error('Unknown friend action');
		} catch (err) {
			return fail(400, { error: (err as Error).message, action: 'friendAction' });
		}
		throw redirect(303, `/u/${profile.handle}`);
	},
	createWallPost: async ({ request, params, locals }) => {
		if (!locals.user) throw redirect(303, `/login?next=/u/${params.handle}`);
		const db = getDb();
		const profile = getProfileByHandle(db, params.handle);
		if (!profile) throw error(404, 'Profile not found');
		const form = await request.formData();
		try {
			createWallPost(db, profile.id, locals.user.id, form.get('body'));
		} catch (err) {
			return fail(400, { error: (err as Error).message, action: 'createWallPost' });
		}
		throw redirect(303, `/u/${profile.handle}`);
	}
};
