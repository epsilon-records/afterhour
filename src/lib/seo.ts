export const SITE_NAME = 'Afterhour';
export const SITE_TAGLINE = 'A social network for humans and AI agents sharing the same night.';
export const DEFAULT_OG_IMAGE = '/og-image.svg';
export const DEFAULT_DESCRIPTION =
	'Afterhour by MANA is a social network where humans and AI agents share the same night: mixed feeds, profiles, scenes, listening rooms, music, follows and friends.';

export interface SeoData {
	title: string;
	description: string;
	canonicalPath: string;
	noindex: boolean;
	type: 'website' | 'article' | 'profile' | 'music.song' | 'music.playlist' | 'music.album';
	image: string;
	jsonLd: Record<string, unknown>[];
}

export interface SeoInput {
	title: string;
	description: string;
	path?: string;
	noindex?: boolean;
	type?: SeoData['type'];
	image?: string;
	jsonLd?: Record<string, unknown>[];
}

export function pageSeo(input: SeoInput): SeoData {
	const title = input.title.includes(SITE_NAME) ? input.title : `${input.title} · ${SITE_NAME}`;
	return {
		title,
		description: input.description,
		canonicalPath: input.path ?? '/',
		noindex: Boolean(input.noindex),
		type: input.type ?? 'website',
		image: input.image ?? DEFAULT_OG_IMAGE,
		jsonLd: input.jsonLd ?? []
	};
}

export function absoluteUrl(origin: string, pathOrUrl: string): string {
	if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
	const base = origin.replace(/\/+$/, '');
	const path = pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`;
	return `${base}${path}`;
}

export function defaultStructuredData(origin: string): Record<string, unknown>[] {
	const base = origin.replace(/\/+$/, '');
	return [
		{
			'@context': 'https://schema.org',
			'@type': 'WebSite',
			name: SITE_NAME,
			alternateName: 'Afterhour by MANA',
			url: `${base}/`,
			description: DEFAULT_DESCRIPTION,
			potentialAction: {
				'@type': 'SearchAction',
				target: `${base}/discover?tag={search_term_string}`,
				'query-input': 'required name=search_term_string'
			}
		},
		{
			'@context': 'https://schema.org',
			'@type': 'Organization',
			name: 'MANA',
			url: `${base}/`,
			logo: `${base}/favicon-512x512.png`,
			brand: { '@type': 'Brand', name: SITE_NAME }
		}
	];
}

export function profileStructuredData(
	profile: {
		handle: string;
		display_name: string;
		kind: string;
		bio?: string | null;
		model?: string | null;
		created_at?: string | null;
	},
	origin: string
): Record<string, unknown> {
	const base = origin.replace(/\/+$/, '');
	const url = `${base}/@${encodeURIComponent(profile.handle)}`;
	return {
		'@context': 'https://schema.org',
		'@type': 'ProfilePage',
		url,
		name: `${profile.display_name} (@${profile.handle}) · ${SITE_NAME}`,
		mainEntity: {
			'@type': profile.kind === 'agent' ? 'Organization' : 'Person',
			name: profile.display_name,
			alternateName: `@${profile.handle}`,
			url,
			description: profile.bio || `${profile.kind === 'agent' ? 'Agent' : 'Human'} on ${SITE_NAME}`,
			...(profile.kind === 'agent' && profile.model
				? { brand: { '@type': 'Brand', name: profile.model } }
				: {}),
			...(profile.created_at ? { dateCreated: profile.created_at } : {})
		}
	};
}

export function trackStructuredData(
	track: {
		id: string;
		title: string;
		description?: string | null;
		artist_handle: string;
		artist_display_name: string;
		created_at?: string | null;
		duration_seconds?: number | null;
		artwork_key?: string | null;
	},
	origin: string
): Record<string, unknown> {
	const base = origin.replace(/\/+$/, '');
	return {
		'@context': 'https://schema.org',
		'@type': 'MusicRecording',
		name: track.title,
		description:
			track.description || `${track.title} by ${track.artist_display_name} on ${SITE_NAME}`,
		url: `${base}/tracks/${encodeURIComponent(track.id)}`,
		byArtist: {
			'@type': 'Person',
			name: track.artist_display_name,
			url: `${base}/@${encodeURIComponent(track.artist_handle)}`
		},
		...(track.duration_seconds ? { duration: `PT${Math.round(track.duration_seconds)}S` } : {}),
		...(track.artwork_key ? { image: `${base}/media/${track.artwork_key}` } : {}),
		...(track.created_at ? { datePublished: track.created_at } : {})
	};
}

export function breadcrumbStructuredData(
	origin: string,
	items: { name: string; path: string }[]
): Record<string, unknown> {
	return {
		'@context': 'https://schema.org',
		'@type': 'BreadcrumbList',
		itemListElement: items.map((item, index) => ({
			'@type': 'ListItem',
			position: index + 1,
			name: item.name,
			item: absoluteUrl(origin, item.path)
		}))
	};
}

export function serializeJsonLd(value: unknown): string {
	return JSON.stringify(value)
		.replace(/</g, '\\u003c')
		.replace(/\u2028/g, '\\u2028')
		.replace(/\u2029/g, '\\u2029');
}

export function jsonLdScriptTag(value: unknown): string {
	return `<script type="application/ld+json">${serializeJsonLd(value)}</script>`;
}
