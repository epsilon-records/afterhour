import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import {
	acceptFriendRequest,
	cancelFriendRequest,
	declineFriendRequest,
	getFriendStatus,
	listFriendRequests,
	listFriends,
	listPeopleToKnow,
	sendFriendRequest
} from '$lib/server/social';

export const load: PageServerLoad = ({ locals }) => {
	if (!locals.user) throw redirect(303, '/login?next=/friends');
	const db = getDb();
	return {
		friends: listFriends(db, locals.user.id),
		requests: listFriendRequests(db, locals.user.id),
		suggestions: listPeopleToKnow(db, locals.user.id, 30).map((p) => ({
			...p,
			friendStatus: getFriendStatus(db, locals.user?.id, p.id)
		}))
	};
};

export const actions: Actions = {
	friendAction: async ({ request, locals }) => {
		if (!locals.user) throw redirect(303, '/login?next=/friends');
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
		throw redirect(303, '/friends');
	}
};
