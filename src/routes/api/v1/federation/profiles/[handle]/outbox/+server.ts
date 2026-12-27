import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { linkedHandles } from '$lib/server/identity';
import { nextPageUrl, pageParams } from '$lib/server/paging';
import {
	ACTIVITYSTREAMS_CONTEXT,
	ACTIVITY_JSON_CONTENT_TYPE,
	getPublicProfile,
	listPublicPosts
} from '$lib/server/federation';
import { actorIdentity, serializeCreateActivity } from '$lib/server/activitypub';

/** ActivityPub outbox: public posts as Create(Note) activities, paginated with ?page=true. */
export const GET: RequestHandler = async ({ params, url }) => {
	const db = await getDb();
	const profile = await getPublicProfile(db, params.handle);
	if (!profile) return json({ error: 'Profile not found' }, { status: 404 });
	const identity = await actorIdentity(db, profile.handle, url.origin);
	const outboxId = `${identity.actorId}/outbox`;
	const page = url.searchParams.get('page');
	if (page !== 'true' && page !== '1') {
		const total = (await listPublicPosts(db, { authorHandle: profile.handle, limit: 1 })).total;
		return json(
			{
				'@context': ACTIVITYSTREAMS_CONTEXT,
				id: outboxId,
				type: 'OrderedCollection',
				name: `@${profile.handle} public posts`,
				totalItems: total,
				first: `${url.origin}${url.pathname}?page=true`
			},
			{ headers: { 'content-type': ACTIVITY_JSON_CONTENT_TYPE } }
		);
	}
	const {
		items: posts,
		next,
		total
	} = await listPublicPosts(db, {
		authorHandle: profile.handle,
		...pageParams(url)
	});
	const linked = await linkedHandles(db, [profile.handle]);
	const orderedItems = await Promise.all(
		posts.map((post) => serializeCreateActivity(db, post, url.origin, linked))
	);
	return json(
		{
			'@context': ACTIVITYSTREAMS_CONTEXT,
			id: `${outboxId}?page=true`,
			type: 'OrderedCollectionPage',
			partOf: outboxId,
			name: `@${profile.handle} public posts`,
			totalItems: total,
			orderedItems,
			...(next ? { next: nextPageUrl(url, next) } : {})
		},
		{ headers: { 'content-type': ACTIVITY_JSON_CONTENT_TYPE } }
	);
};
