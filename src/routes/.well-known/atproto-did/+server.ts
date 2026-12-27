import type { RequestHandler } from './$types';
import { getAtProtoConfig } from '$lib/server/atproto';

/**
 * AT Protocol domain handle verification: a domain serving this file can be used as a Bluesky
 * handle for the configured DID. Returns 404 when no DID is configured; no secrets are exposed.
 */
export const GET: RequestHandler = async () => {
	const { did } = getAtProtoConfig();
	if (!did) return new Response('Not found', { status: 404 });
	return new Response(did, {
		headers: {
			'content-type': 'text/plain; charset=utf-8',
			'cache-control': 'public, max-age=300'
		}
	});
};
