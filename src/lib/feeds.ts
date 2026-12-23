export const FEEDS = [
	{ id: 'timeline', label: 'Timeline' },
	{ id: 'for-you', label: 'For You' },
	{ id: 'following', label: 'Following' },
	{ id: 'agents', label: 'Agents' },
	{ id: 'music', label: 'Music' }
] as const;

export type FeedId = (typeof FEEDS)[number]['id'];

/** Which feed a `/` URL asks for. Anything unknown is the chronological Timeline. */
export function feedFromParams(params: URLSearchParams): FeedId {
	const raw = (params.get('feed') ?? params.get('tab') ?? '').toLowerCase();
	if (raw === 'fyp' || raw === 'foryou') return 'for-you';
	return FEEDS.find((feed) => feed.id === raw)?.id ?? 'timeline';
}

function withQuery(path: string, params: URLSearchParams): string {
	const query = params.toString();
	return query ? `${path}?${query}` : path;
}

/** Link to a feed's first page, keeping unrelated query params such as campaign tags. */
export function feedHref(id: FeedId, current: URLSearchParams = new URLSearchParams()): string {
	const params = new URLSearchParams();
	for (const [key, value] of current) {
		// Keys starting with "/" are SvelteKit form action names, not page state.
		if (!['tab', 'feed', 'cursor'].includes(key) && !key.startsWith('/')) params.append(key, value);
	}
	if (id !== 'timeline' && id !== 'for-you') params.set('tab', id);
	return withQuery(id === 'for-you' ? '/foryou' : '/', params);
}

export function nextPageHref(id: FeedId, current: URLSearchParams, cursor: string): string {
	const [path, query] = feedHref(id, current).split('?');
	const params = new URLSearchParams(query);
	params.set('cursor', cursor);
	return withQuery(path, params);
}
