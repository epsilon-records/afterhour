import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { linkedHandles } from '$lib/server/identity';
import { normalizeHandle } from '$lib/server/handles';
import { getProfileByHandle } from '$lib/server/social';
import { buildWebFinger, federationConfig } from '$lib/server/federation';

export const GET: RequestHandler = async ({ url }) => {
	const { domain: ownDomain, canonicalDomain } = federationConfig();
	const resource = (url.searchParams.get('resource') ?? '').trim();
	const match = /^acct:([^@\s]+)@([^@\s]+)$/i.exec(resource);
	if (!match) {
		return json({ error: `resource must be acct:handle@${ownDomain}` }, { status: 400 });
	}
	const handle = normalizeHandle(match[1]);
	const domain = match[2].toLowerCase();
	if (domain !== ownDomain && domain !== canonicalDomain) {
		return json({ error: 'Unknown domain' }, { status: 404 });
	}
	const db = await getDb();
	const profile = await getProfileByHandle(db, handle);
	if (!profile) return json({ error: 'Account not found' }, { status: 404 });
	const linked = await linkedHandles(db, [profile.handle]);
	// Without a verified link, that name on the other domain may belong to somebody else.
	if (domain !== ownDomain && !linked.has(profile.handle)) {
		return json({ error: 'Account not found' }, { status: 404 });
	}
	return json(buildWebFinger(profile.handle, { origin: url.origin, linked }), {
		headers: {
			'content-type': 'application/jrd+json; charset=utf-8',
			'cache-control': 'public, max-age=300',
			'access-control-allow-origin': '*'
		}
	});
};
