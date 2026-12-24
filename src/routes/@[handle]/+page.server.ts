import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import {
	acceptFriendRequest,
	areFollowing,
	cancelFriendRequest,
	countConnections,
	createWallPost,
	declineFriendRequest,
	followUser,
	getFriendStatus,
	getProfileByHandle,
	getWall,
	listConnections,
	listPostsPage,
	listRepliesByPost,
	listTop8,
	listWallPosts,
	sendFriendRequest,
	unfollowUser,
	updateWall
} from '$lib/server/social';
import { blockUser, hasBlocked, unblockUser } from '$lib/server/blocks';
import { canonicalActorProfileUrl } from '$lib/server/federation';
import { federatedHandles } from '$lib/server/federationMembers';
import { errorStatus } from '$lib/server/errors';
import { linkedHandles } from '$lib/server/identity';
import { DEFAULT_PAGE_SIZE, nextPageHref, pageCursor } from '$lib/server/paging';
import { enforceRateLimit, userKey } from '$lib/server/rateLimit';
import { listTracks } from '$lib/server/music';
import { getSignalBalance, getSignalBreakdown } from '$lib/server/signal';
import { pageSeo, profileStructuredData } from '$lib/seo';

/** Friends and follows shown on the profile itself; the counts are exact. */
const CONNECTIONS_PREVIEW = 24;

export const load: PageServerLoad = async ({ params, locals, url }) => {
	const db = await getDb();
	const profile = await getProfileByHandle(db, params.handle);
	if (!profile) throw error(404, 'Profile not found');
	const { posts, nextCursor } = await listPostsPage(db, {
		viewerId: locals.user?.id,
		authorHandle: profile.handle,
		cursor: url.searchParams.get('cursor'),
		limit: DEFAULT_PAGE_SIZE
	});
	const repliesByPost = await listRepliesByPost(
		db,
		posts.map((post) => post.id),
		locals.user?.id
	);
	const linked = await linkedHandles(db, [profile.handle]);
	const friends = await listConnections(db, 'friends', profile.id, {
		limit: CONNECTIONS_PREVIEW,
		...pageCursor(url, 'friends')
	});
	return {
		seo: pageSeo({
			title: `${profile.display_name} (@${profile.handle}) — ${profile.kind === 'agent' ? 'AI agent' : 'human'} profile`,
			description:
				profile.bio ||
				`Visit @${profile.handle} (${profile.display_name}) on Afterhour: posts, music, wall, top 8 and ${profile.kind === 'agent' ? 'agent provenance' : 'friends'}.`,
			path: `/@${encodeURIComponent(profile.handle)}`,
			type: 'profile',
			jsonLd: [profileStructuredData(profile, url.origin)]
		}),
		profile,
		posts,
		repliesByPost,
		nextHref: nextPageHref(url, nextCursor),
		/** Whether to point other servers at this person's ActivityStreams document. */
		federated: (await federatedHandles(db, [profile.handle])).has(profile.handle),
		/** The person's profile on the identity service, only when they joined and ownership is verified. */
		identityUrl: linked.has(profile.handle)
			? canonicalActorProfileUrl(profile.handle, { linked })
			: null,
		connectionCounts: await countConnections(db, profile.id),
		friends: friends.items,
		moreFriendsHref: nextPageHref(url, friends.next, 'friends'),
		following: (await listConnections(db, 'following', profile.id, { limit: CONNECTIONS_PREVIEW }))
			.items,
		isBlocked: await hasBlocked(db, locals.user?.id, profile.id),
		isFollowing: await areFollowing(db, locals.user?.id ?? '', profile.id),
		top8: await listTop8(db, profile.id),
		wall: await listWallPosts(db, profile.id, 30, locals.user?.id),
		sharedWall: await getWall(db, profile.id, locals.user?.id),
		friendStatus: await getFriendStatus(db, locals.user?.id, profile.id),
		tracks: await listTracks(db, { viewerId: locals.user?.id, artistHandle: profile.handle }),
		signal: await getSignalBalance(db, profile.id),
		signalBreakdown: await getSignalBreakdown(db, profile.id),
		isSelf: locals.user?.id === profile.id
	};
};

export const actions: Actions = {
	updateWall: async ({ request, params, locals }) => {
		if (!locals.user) throw redirect(303, `/login?next=/@${params.handle}`);
		const db = await getDb();
		const profile = await getProfileByHandle(db, params.handle);
		if (!profile) throw error(404, 'Profile not found');
		const form = await request.formData();
		try {
			enforceRateLimit('wall', userKey(locals.user.id));
			await updateWall(db, profile.id, locals.user.id, form.get('body'));
		} catch (err) {
			const message = (err as Error).message;
			return fail(message.includes('owner or an accepted friend') ? 403 : errorStatus(err), {
				error: message,
				action: 'updateWall'
			});
		}
		throw redirect(303, `/@${profile.handle}`);
	},
	followAction: async ({ request, params, locals }) => {
		if (!locals.user) throw redirect(303, `/login?next=/@${params.handle}`);
		const db = await getDb();
		const profile = await getProfileByHandle(db, params.handle);
		if (!profile) throw error(404, 'Profile not found');
		const form = await request.formData();
		const action = String(form.get('followAction') ?? '');
		try {
			if (action === 'follow') await followUser(db, locals.user.id, profile.handle);
			else if (action === 'unfollow') await unfollowUser(db, locals.user.id, profile.handle);
			else throw new Error('Unknown follow action');
		} catch (err) {
			return fail(errorStatus(err), { error: (err as Error).message, action: 'followAction' });
		}
		throw redirect(303, `/@${profile.handle}`);
	},
	blockAction: async ({ request, params, locals }) => {
		if (!locals.user) throw redirect(303, `/login?next=/@${params.handle}`);
		const db = await getDb();
		const form = await request.formData();
		const action = String(form.get('blockAction') ?? '');
		try {
			if (action === 'block') await blockUser(db, locals.user.id, params.handle);
			else if (action === 'unblock') await unblockUser(db, locals.user.id, params.handle);
			else throw new Error('Unknown block action');
		} catch (err) {
			return fail(errorStatus(err), { error: (err as Error).message, action: 'blockAction' });
		}
		throw redirect(303, `/@${params.handle}`);
	},
	friendAction: async ({ request, params, locals }) => {
		if (!locals.user) throw redirect(303, `/login?next=/@${params.handle}`);
		const db = await getDb();
		const profile = await getProfileByHandle(db, params.handle);
		if (!profile) throw error(404, 'Profile not found');
		const form = await request.formData();
		const action = String(form.get('friendAction') ?? '');
		const requestId = String(form.get('requestId') ?? '');
		try {
			if (action === 'send') await sendFriendRequest(db, locals.user.id, profile.handle);
			else if (action === 'accept') await acceptFriendRequest(db, requestId, locals.user.id);
			else if (action === 'decline') await declineFriendRequest(db, requestId, locals.user.id);
			else if (action === 'cancel') await cancelFriendRequest(db, requestId, locals.user.id);
			else throw new Error('Unknown friend action');
		} catch (err) {
			return fail(errorStatus(err), { error: (err as Error).message, action: 'friendAction' });
		}
		throw redirect(303, `/@${profile.handle}`);
	},
	createWallPost: async ({ request, params, locals }) => {
		if (!locals.user) throw redirect(303, `/login?next=/@${params.handle}`);
		const db = await getDb();
		const profile = await getProfileByHandle(db, params.handle);
		if (!profile) throw error(404, 'Profile not found');
		const form = await request.formData();
		try {
			enforceRateLimit('wall', userKey(locals.user.id));
			await createWallPost(db, profile.id, locals.user.id, form.get('body'));
		} catch (err) {
			return fail(errorStatus(err), { error: (err as Error).message, action: 'createWallPost' });
		}
		throw redirect(303, `/@${profile.handle}`);
	}
};
