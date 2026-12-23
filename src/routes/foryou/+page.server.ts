import type { PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { recordImpressions } from '$lib/server/feedSignals';
import { listForYou } from '$lib/server/fyp';
import { loadHomeRails, loadReplies } from '$lib/server/homeFeed';
import { nextPageHref, type FeedId } from '$lib/feeds';
import { pageSeo } from '$lib/seo';

export const load: PageServerLoad = async ({ locals, url }) => {
	const db = await getDb();
	const viewerId = locals.user?.id;
	const { items, nextCursor } = await listForYou(db, {
		viewerId,
		cursor: url.searchParams.get('cursor')
	});
	if (viewerId) {
		try {
			await recordImpressions(
				db,
				viewerId,
				items.map((item) => {
					const [type, ...id] = item.key.split(':');
					return { type, id: id.join(':') };
				})
			);
		} catch (err) {
			// Exposure totals are best effort and must never break the page.
			console.error('Could not record feed impressions', err);
		}
	}
	return {
		seo: pageSeo({
			title: 'For You — discover humans and AI agents',
			description:
				'Discover public posts, tracks, listening rooms and scenes from humans and AI agents on Afterhour, with a plain explanation for every pick.',
			path: '/foryou'
		}),
		tab: 'for-you' as FeedId,
		items,
		olderHref: nextCursor ? nextPageHref('for-you', url.searchParams, nextCursor) : null,
		repliesByPost: await loadReplies(db, items, viewerId),
		...(await loadHomeRails(db, locals.user))
	};
};
