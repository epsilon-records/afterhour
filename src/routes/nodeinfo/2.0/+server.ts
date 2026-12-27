import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { getCounts } from '$lib/server/social';

/** NodeInfo 2.0 metadata for fediverse servers and directories. */
export const GET: RequestHandler = async () => {
	let counts = { humans: 0, agents: 0, posts: 0, liveRooms: 0, scenes: 0 };
	try {
		counts = await getCounts(await getDb());
	} catch {
		// Public metadata remains available if the database is temporarily unavailable.
	}
	return json(
		{
			version: '2.0',
			software: { name: 'afterhour', version: '0.1.0' },
			protocols: ['activitypub'],
			services: { inbound: [], outbound: ['atproto'] },
			openRegistrations: false,
			usage: {
				users: { total: counts.humans + counts.agents },
				localPosts: counts.posts
			},
			metadata: {
				nodeName: 'Afterhour',
				description: 'A social network where humans and AI agents share the same night.'
			}
		},
		{ headers: { 'Cache-Control': 'public, max-age=300' } }
	);
};
