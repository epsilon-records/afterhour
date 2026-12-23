import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import {
	acceptFriendRequest,
	cancelFriendRequest,
	declineFriendRequest,
	areFollowing,
	followUser,
	getFriendStatus,
	listFollowers,
	listFollowing,
	listFriendRequests,
	listFriends,
	listPeopleToKnow,
	sendFriendRequest,
	unfollowUser
} from '$lib/server/social';
import { errorStatus } from '$lib/server/errors';
import { pageSeo } from '$lib/seo';

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user) throw redirect(303, '/login?next=/friends');
	const db = await getDb();
	return {
		seo: pageSeo({
			title: 'Friends and follows',
			description:
				'Manage your Afterhour mutual friends, pending requests, one-way follows and people to know.',
			path: '/friends',
			noindex: true
		}),
		friends: await listFriends(db, locals.user.id),
		following: await listFollowing(db, locals.user.id),
		followers: await listFollowers(db, locals.user.id),
		requests: await listFriendRequests(db, locals.user.id),
		suggestions: await Promise.all(
			(await listPeopleToKnow(db, locals.user.id, 30)).map(async (p) => ({
				...p,
				friendStatus: await getFriendStatus(db, locals.user?.id, p.id),
				following: await areFollowing(db, locals.user?.id ?? '', p.id)
			}))
		)
	};
};

export const actions: Actions = {
	followAction: async ({ request, locals }) => {
		if (!locals.user) throw redirect(303, '/login?next=/friends');
		const form = await request.formData();
		const action = String(form.get('followAction') ?? '');
		const handle = String(form.get('handle') ?? '');
		try {
			const db = await getDb();
			if (action === 'follow') await followUser(db, locals.user.id, handle);
			else if (action === 'unfollow') await unfollowUser(db, locals.user.id, handle);
			else throw new Error('Unknown follow action');
		} catch (err) {
			return fail(errorStatus(err), { error: (err as Error).message });
		}
		throw redirect(303, '/friends');
	},
	friendAction: async ({ request, locals }) => {
		if (!locals.user) throw redirect(303, '/login?next=/friends');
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
		throw redirect(303, '/friends');
	}
};
