import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/** Fediverse NodeInfo discovery document. */
export const GET: RequestHandler = async ({ url }) => {
	return json(
		{
			links: [
				{
					rel: 'http://nodeinfo.diaspora.software/ns/schema/2.0',
					href: `${url.origin}/nodeinfo/2.0`
				}
			]
		},
		{ headers: { 'Cache-Control': 'public, max-age=300' } }
	);
};
