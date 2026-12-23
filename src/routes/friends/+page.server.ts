import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import {
	acceptFriendRequest,
	cancelFriendRequest,
	declineFriendRequest,
	followUser,
	countConnections,
	listConnections,
	listFriendRequests,
	listPeopleToKnow,
	listRelationships,
	sendFriendRequest,
	unfollowUser,
	type ConnectionKind
} from '$lib/server/social';
import { errorStatus } from '$lib/server/errors';
import { MAX_PAGE_SIZE, nextPageHref, pageCursor } from '$lib/server/paging';
import { pageSeo } from '$lib/seo';

export const load: PageServerLoad = async ({ locals, url }) => {
	if (!locals.user) throw redirect(303, '/login?next=/friends');
	const db = await getDb();
	const userId = locals.user.id;
	const connections = (kind: ConnectionKind) =>
		listConnections(db, kind, userId, { limit: MAX_PAGE_SIZE, ...pageCursor(url, kind) });
	const friends = await connections('friends');
	const following = await connections('following');
	const followers = await connections('followers');
	const people = await listPeopleToKnow(db, userId, 30);
	const relationships = await listRelationships(
		db,
		userId,
		people.map((p) => p.id)
	);
	return {
		seo: pageSeo({
			title: 'Friends and follows',
			description:
				'Manage your Afterhour mutual friends, pending requests, one-way follows and people to know.',
			path: '/friends',
			noindex: true
		}),
		connectionCounts: await countConnections(db, userId),
		friends: friends.items,
		following: following.items,
		followers: followers.items,
		nextHref: {
			friends: nextPageHref(url, friends.next, 'friends'),
			following: nextPageHref(url, following.next, 'following'),
			followers: nextPageHref(url, followers.next, 'followers')
		},
		requests: await listFriendRequests(db, userId),
		suggestions: people.map((p) => ({ ...p, ...relationships.get(p.id)! }))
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
