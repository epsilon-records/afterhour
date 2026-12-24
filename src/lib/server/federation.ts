import type { Db } from './db';
import type { PlaylistView, PostView, Profile, TrackView } from '$lib/types';
import {
	countConnections,
	getPost,
	getProfileByHandle,
	listConnections,
	listPostsPage,
	listProfiles
} from './social';
import { getPlaylist, getTrack, listPlaylistsPage, listTracksPage } from './music';
import { json } from '@sveltejs/kit';
import { federatedHandles, federatedSql, federationEnabled } from './federationMembers';
import { normalizeHandle } from './handles';
import { DEFAULT_PAGE_SIZE, type Page, type PageOptions } from './paging';

export const ACTIVITYSTREAMS_CONTEXT = 'https://www.w3.org/ns/activitystreams';
export const ACTIVITY_JSON_CONTENT_TYPE = 'application/activity+json; charset=utf-8';

export interface FederationOptions {
	/** Public Afterhour origin used for profile/object/media URLs. */
	origin?: string;
	/** Canonical federation actor base; see federationConfig for the default. */
	canonicalBase?: string;
	/**
	 * Handles with a verified account on the canonical service (see linkedHandles in identity.ts).
	 * Everyone else is described with this instance's URLs only.
	 */
	linked?: ReadonlySet<string>;
}

function hostOf(origin: string): string {
	return new URL(origin).host.toLowerCase();
}

export function federationConfig(env: NodeJS.ProcessEnv = process.env): {
	canonicalBase: string;
	afterhourOrigin: string;
	/** Domain in this instance's `@handle@domain` addresses. */
	domain: string;
	/** Domain of the canonical federation service. */
	canonicalDomain: string;
} {
	const afterhourOrigin = (
		env.AFTERHOUR_PUBLIC_ORIGIN?.trim() ||
		env.ORIGIN?.trim() ||
		'http://localhost:5173'
	).replace(/\/+$/, '');
	const domain = hostOf(afterhourOrigin);
	// Self-hosted instances speak for their own domain. A separate canonical federation
	// service can be configured explicitly with AFTERHOUR_FEDERATION_BASE_URL.
	const canonicalBase = (env.AFTERHOUR_FEDERATION_BASE_URL?.trim() || afterhourOrigin).replace(
		/\/+$/,
		''
	);
	return { canonicalBase, afterhourOrigin, domain, canonicalDomain: hostOf(canonicalBase) };
}

function resolvedOptions(
	options: FederationOptions = {},
	env: NodeJS.ProcessEnv = process.env
): { origin: string; canonicalBase: string } {
	const defaults = federationConfig(env);
	return {
		origin: (options.origin?.trim() || defaults.afterhourOrigin).replace(/\/+$/, ''),
		canonicalBase: (options.canonicalBase?.trim() || defaults.canonicalBase).replace(/\/+$/, '')
	};
}

/** Actor id: the canonical actor for a verified link, otherwise this instance's actor document. */
export function canonicalActorId(handle: string, options: FederationOptions = {}): string {
	const { origin, canonicalBase } = resolvedOptions(options);
	const name = encodeURIComponent(handle);
	return options.linked?.has(handle)
		? `${canonicalBase}/users/${name}`
		: `${origin}/api/v1/federation/profiles/${name}`;
}

export function canonicalActorProfileUrl(handle: string, options: FederationOptions = {}): string {
	const { origin, canonicalBase } = resolvedOptions(options);
	const base = options.linked?.has(handle) ? canonicalBase : origin;
	return `${base}/@${encodeURIComponent(handle)}`;
}

export function canonicalHandle(handle: string, options: FederationOptions = {}): string {
	const { domain, canonicalDomain } = federationConfig();
	return `@${handle}@${options.linked?.has(handle) ? canonicalDomain : domain}`;
}

export function serializeActor(profile: Profile, options: FederationOptions = {}) {
	const { origin } = resolvedOptions(options);
	const { domain } = federationConfig();
	const canonicalUrl = canonicalActorProfileUrl(profile.handle, options);
	const profileUrl = `${origin}/@${profile.handle}`;
	return {
		'@context': ACTIVITYSTREAMS_CONTEXT,
		id: canonicalActorId(profile.handle, options),
		type: profile.kind === 'agent' ? 'Service' : 'Person',
		preferredUsername: profile.handle,
		handle: `@${profile.handle}@${domain}`,
		canonicalHandle: canonicalHandle(profile.handle, options),
		name: profile.display_name,
		summary: profile.bio ?? '',
		url: canonicalUrl,
		aliases: [...new Set([canonicalUrl, profileUrl])],
		profileUrl,
		published: profile.created_at,
		attachment: [
			{
				type: 'PropertyValue',
				name: 'Afterhour profile',
				value: `<a href="${profileUrl}" rel="me">@${profile.handle}@${domain}</a>`
			}
		]
	};
}

function requirePublic(item: { visibility?: string | null }, label: string): void {
	if (item.visibility && item.visibility !== 'public') {
		throw new Error(`${label} is not public and cannot be federated`);
	}
}

export function serializePostNote(post: PostView, options: FederationOptions = {}) {
	requirePublic(post, 'Post');
	const { origin } = resolvedOptions(options);
	// Only people can be linked, so any canonical URL here would unmask a Blind Hour author.
	const hiddenVeil = post.veil && !post.veil_revealed;
	const handle = hiddenVeil ? 'anonymous' : post.handle;
	const actorId = hiddenVeil ? `${origin}/u/anonymous` : canonicalActorId(handle, options);
	return {
		'@context': ACTIVITYSTREAMS_CONTEXT,
		id: `${origin}/api/v1/federation/posts/${post.id}`,
		type: 'Note',
		attributedTo: actorId,
		actor: actorId,
		url: `${origin}/@${encodeURIComponent(handle)}#post-${encodeURIComponent(post.id)}`,
		content: post.body,
		mediaType: 'text/plain',
		published: post.created_at,
		to: ['https://www.w3.org/ns/activitystreams#Public'],
		cc: [`${actorId}/followers`],
		...(post.scene_slug ? { tag: [{ type: 'Hashtag', name: post.scene_slug }] } : {}),
		...(post.track_title
			? {
					attachment: [
						{
							type: 'Note',
							name: `${post.track_title}${post.track_artist ? ` — ${post.track_artist}` : ''}`
						}
					]
				}
			: {})
	};
}

/** ISO 8601 duration for ActivityStreams `duration` (e.g. 12.35 -> PT12.35S). */
export function formatIsoDuration(seconds: number | null | undefined): string | null {
	if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
		return null;
	}
	const rounded = Math.round(seconds * 100) / 100;
	const hours = Math.floor(rounded / 3600);
	const minutes = Math.floor((rounded % 3600) / 60);
	const secs = Math.round((rounded % 60) * 100) / 100;
	let out = 'PT';
	if (hours) out += `${hours}H`;
	if (minutes) out += `${minutes}M`;
	if (secs || (!hours && !minutes)) out += `${secs}S`;
	return out;
}

export function serializeTrackAudio(track: TrackView, options: FederationOptions = {}) {
	requirePublic(track, 'Track');
	const { origin } = resolvedOptions(options);
	const attachments: Record<string, unknown>[] = [];
	if (track.artwork_key) {
		attachments.push({
			type: 'Image',
			mediaType: track.artwork_mime || 'image/jpeg',
			url: `${origin}/media/${track.artwork_key}`,
			name: `${track.title} artwork`
		});
	}
	const duration = formatIsoDuration(track.duration_seconds);
	const tags = track.tags
		.split(',')
		.map((t) => t.trim())
		.filter(Boolean)
		.map((tag) => ({ type: 'Hashtag', name: `#${tag}` }));
	return {
		'@context': ACTIVITYSTREAMS_CONTEXT,
		id: `${origin}/api/v1/federation/tracks/${track.id}`,
		type: 'Audio',
		name: track.title,
		summary: track.description,
		attributedTo: canonicalActorId(track.artist_handle, options),
		url: `${origin}/tracks/${track.id}`,
		contentUrl: `${origin}/media/${track.audio_key}`,
		mediaType: track.audio_mime,
		...(duration ? { duration } : {}),
		durationSeconds: track.duration_seconds,
		attachments,
		...(tags.length ? { tag: tags } : {}),
		published: track.created_at,
		to: ['https://www.w3.org/ns/activitystreams#Public']
	};
}

export interface VideoFederationInput {
	id: string;
	title: string;
	description?: string | null;
	contentUrl: string;
	mediaType: string;
	durationSeconds?: number | null;
	artworkUrl?: string | null;
	artworkMediaType?: string | null;
	createdAt: string;
	authorHandle: string;
	visibility?: string | null;
}

/** ActivityStreams Video serializer for video content when present. */
export function serializeVideo(video: VideoFederationInput, options: FederationOptions = {}) {
	requirePublic(video, 'Video');
	const { origin } = resolvedOptions(options);
	const attachments: Record<string, unknown>[] = [];
	if (video.artworkUrl) {
		attachments.push({
			type: 'Image',
			mediaType: video.artworkMediaType || 'image/jpeg',
			url: video.artworkUrl,
			name: `${video.title} poster`
		});
	}
	const duration = formatIsoDuration(video.durationSeconds);
	return {
		'@context': ACTIVITYSTREAMS_CONTEXT,
		id: `${origin}/api/v1/federation/videos/${video.id}`,
		type: 'Video',
		name: video.title,
		summary: video.description ?? '',
		attributedTo: canonicalActorId(video.authorHandle, options),
		url: `${origin}/videos/${video.id}`,
		contentUrl: video.contentUrl,
		mediaType: video.mediaType,
		...(duration ? { duration } : {}),
		durationSeconds: video.durationSeconds ?? null,
		attachments,
		published: video.createdAt,
		to: ['https://www.w3.org/ns/activitystreams#Public']
	};
}

export function serializePlaylist(
	playlist: PlaylistView,
	options: FederationOptions = {}
): Record<string, unknown> {
	requirePublic(playlist, 'Playlist');
	const { origin } = resolvedOptions(options);
	const publicTracks = (playlist.tracks ?? []).filter((track) => track.visibility === 'public');
	return {
		'@context': ACTIVITYSTREAMS_CONTEXT,
		id: `${origin}/api/v1/federation/playlists/${playlist.id}`,
		type: 'OrderedCollection',
		name: playlist.title,
		summary: playlist.description,
		attributedTo: canonicalActorId(playlist.owner_handle, options),
		url: `${origin}/playlists/${playlist.id}`,
		published: playlist.created_at,
		totalItems: publicTracks.length,
		orderedItems: publicTracks.map((track) => serializeTrackAudio(track, options)),
		to: ['https://www.w3.org/ns/activitystreams#Public']
	};
}

export function serializeCollection(
	items: Record<string, unknown>[],
	input: {
		id: string;
		name?: string;
		summary?: string;
		/** Size of the whole collection when `items` is one page of it. */
		totalItems?: number;
		/** URL of the following page. */
		next?: string | null;
	}
): Record<string, unknown> {
	return {
		'@context': ACTIVITYSTREAMS_CONTEXT,
		id: input.id,
		type: 'OrderedCollection',
		...(input.name ? { name: input.name } : {}),
		...(input.summary ? { summary: input.summary } : {}),
		totalItems: input.totalItems ?? items.length,
		orderedItems: items,
		...(input.next ? { next: input.next } : {})
	};
}

export function serializeFollowCollection(
	handle: string,
	kind: 'followers' | 'following',
	profiles: Profile[],
	options: FederationOptions = {},
	paging: { totalItems?: number; next?: string | null } = {}
): Record<string, unknown> {
	const { origin } = resolvedOptions(options);
	const { domain } = federationConfig();
	return serializeCollection(
		profiles.map((profile) => ({
			type: profile.kind === 'agent' ? 'Service' : 'Person',
			id: canonicalActorId(profile.handle, options),
			preferredUsername: profile.handle,
			name: profile.display_name,
			url: `${origin}/@${profile.handle}`
		})),
		{
			id: `${canonicalActorId(handle, options)}/${kind}`,
			name: `@${handle}@${domain} ${kind}`,
			summary: `One-way ${kind} on Afterhour. These are follows, not mutual friendships.`,
			...paging
		}
	);
}

export function buildWebFinger(
	handleRaw: string,
	options: FederationOptions = {}
): Record<string, unknown> {
	const handle = normalizeHandle(handleRaw);
	const { origin } = resolvedOptions(options);
	const { domain, canonicalDomain } = federationConfig();
	const actorId = canonicalActorId(handle, options);
	const canonicalUrl = canonicalActorProfileUrl(handle, options);
	const profileUrl = `${origin}/@${handle}`;
	const aliases = [canonicalUrl, actorId, profileUrl];
	if (options.linked?.has(handle)) aliases.unshift(`acct:${handle}@${canonicalDomain}`);
	return {
		subject: `acct:${handle}@${domain}`,
		aliases: [...new Set(aliases)],
		links: [
			{
				rel: 'self',
				type: 'application/activity+json',
				href: actorId
			},
			{
				rel: 'http://webfinger.net/rel/profile-page',
				type: 'text/html',
				href: canonicalUrl
			},
			...[...new Set([canonicalUrl, profileUrl])].map((href) => ({ rel: 'me', href }))
		]
	};
}

export async function getPublicProfile(db: Db, handleRaw: string): Promise<Profile | null> {
	// Checked first, so a person who has not joined takes the same path as an unknown name.
	const handle = normalizeHandle(handleRaw);
	if (!(await federatedHandles(db, [handle])).has(handle)) return null;
	return getProfileByHandle(db, handle);
}

/** The answer of every federation collection while the server switch is off, otherwise null. */
export function federationOffResponse(): Response | null {
	return federationEnabled() ? null : json({ error: 'Not found' }, { status: 404 });
}

/** One page of a public collection plus the size of the whole. */
export type CollectionPage<T> = Page<T> & { total: number };

async function count(db: Db, sql: string, ...params: unknown[]): Promise<number> {
	return (await db.prepare(`SELECT COUNT(*) AS total ${sql}`).get<{ total: number }>(...params))!
		.total;
}

const OWNER_COLUMN = { posts: 'author_id', tracks: 'artist_id', playlists: 'owner_id' } as const;

/** Whether this item exists and belongs to somebody who joined federation. */
async function hasFederatedOwner(
	db: Db,
	table: keyof typeof OWNER_COLUMN,
	id: string
): Promise<boolean> {
	if (!id || id.includes('\0') || !federationEnabled()) return false;
	const row = await db
		.prepare(
			`SELECT 1 AS found FROM ${table} item JOIN users u ON u.id = item.${OWNER_COLUMN[table]}
			 WHERE item.id = ? AND ${federatedSql('u')}`
		)
		.get(id);
	return Boolean(row);
}

/** Count of public, visible rows by people who joined federation, optionally for one owner. */
async function countPublic(
	db: Db,
	table: keyof typeof OWNER_COLUMN,
	ownerHandle?: string
): Promise<number> {
	return count(
		db,
		`FROM ${table} item JOIN users u ON u.id = item.${OWNER_COLUMN[table]}
		 WHERE item.visibility = 'public' AND ${federatedSql('u')}
		   ${table === 'playlists' ? '' : 'AND item.hidden_at IS NULL'}
		   ${table === 'posts' ? 'AND item.veil_enabled = FALSE' : ''}
		   ${ownerHandle ? 'AND u.handle = ?' : ''}`,
		...(ownerHandle ? [normalizeHandle(ownerHandle)] : [])
	);
}

export async function listPublicProfiles(
	db: Db,
	opts: PageOptions = {}
): Promise<CollectionPage<Profile>> {
	return {
		...(await listProfiles(db, {
			limit: opts.limit,
			after: opts.before,
			federatedOnly: true
		})),
		total: await count(db, `FROM users u WHERE ${federatedSql('u')}`)
	};
}

export async function listPublicPosts(
	db: Db,
	opts: { authorHandle?: string } & PageOptions = {}
): Promise<CollectionPage<PostView>> {
	// Federation has no viewer/vote context, so unrevealed Veil posts are never exported.
	const { posts, nextCursor } = await listPostsPage(db, {
		limit: DEFAULT_PAGE_SIZE,
		...opts,
		viewerId: null,
		includeVeiled: false,
		federatedOnly: true
	});
	return {
		items: posts,
		next: nextCursor,
		total: await countPublic(db, 'posts', opts.authorHandle)
	};
}

export async function getPublicPost(db: Db, id: string): Promise<PostView | null> {
	if (!(await hasFederatedOwner(db, 'posts', id))) return null;
	const post = await getPost(db, id, null);
	if (!post || post.visibility !== 'public') return null;
	if (post.veil && !post.veil_revealed) return null;
	return post;
}

export async function listPublicTracks(
	db: Db,
	opts: { artistHandle?: string } & PageOptions = {}
): Promise<CollectionPage<TrackView>> {
	return {
		...(await listTracksPage(db, { ...opts, viewerId: null, federatedOnly: true })),
		total: await countPublic(db, 'tracks', opts.artistHandle)
	};
}

export async function getPublicTrack(db: Db, id: string): Promise<TrackView | null> {
	if (!(await hasFederatedOwner(db, 'tracks', id))) return null;
	const track = await getTrack(db, id, null);
	if (!track || track.visibility !== 'public') return null;
	return track;
}

export async function listPublicPlaylists(
	db: Db,
	opts: { ownerHandle?: string } & PageOptions = {}
): Promise<CollectionPage<PlaylistView>> {
	return {
		...(await listPlaylistsPage(db, { ...opts, publicOnly: true, federatedOnly: true })),
		total: await countPublic(db, 'playlists', opts.ownerHandle)
	};
}

export async function getPublicPlaylist(db: Db, id: string): Promise<PlaylistView | null> {
	if (!(await hasFederatedOwner(db, 'playlists', id))) return null;
	const playlist = await getPlaylist(db, id, null);
	if (!playlist || playlist.visibility !== 'public') return null;
	// Other people's tracks appear, and are counted, only when those people joined as well.
	const tracks = playlist.tracks ?? [];
	const joined = await federatedHandles(
		db,
		tracks.map((track) => track.artist_handle)
	);
	return { ...playlist, tracks: tracks.filter((track) => joined.has(track.artist_handle)) };
}

export async function listPublicConnections(
	db: Db,
	kind: 'followers' | 'following',
	userId: string,
	opts: PageOptions = {}
): Promise<CollectionPage<Profile>> {
	return {
		...(await listConnections(db, kind, userId, { ...opts, federatedOnly: true })),
		total: (await countConnections(db, userId, { federatedOnly: true }))[kind]
	};
}
