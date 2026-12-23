import type { Db } from './db';
import type { PlaylistView, PostView, Profile, TrackView } from '$lib/types';
import { getPost, getProfileByHandle, listFollowers, listFollowing, listPosts } from './social';
import { getPlaylist, getTrack, listPlaylists, listTracks } from './music';

export const ACTIVITYSTREAMS_CONTEXT = 'https://www.w3.org/ns/activitystreams';
export const ACTIVITY_JSON_CONTENT_TYPE = 'application/activity+json; charset=utf-8';

export interface FederationOptions {
	/** Public Afterhour origin used for profile/object/media URLs. */
	origin?: string;
	/** Canonical federation actor base; see federationConfig for the default. */
	canonicalBase?: string;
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

export function canonicalActorId(handle: string, options: FederationOptions = {}): string {
	const { canonicalBase } = resolvedOptions(options);
	return `${canonicalBase}/users/${encodeURIComponent(handle)}`;
}

export function canonicalActorProfileUrl(handle: string, options: FederationOptions = {}): string {
	const { canonicalBase } = resolvedOptions(options);
	return `${canonicalBase}/@${encodeURIComponent(handle)}`;
}

export function canonicalHandle(handle: string): string {
	return `@${handle}@${federationConfig().canonicalDomain}`;
}

export function serializeActor(profile: Profile, options: FederationOptions = {}) {
	const { origin, canonicalBase } = resolvedOptions(options);
	const { domain } = federationConfig();
	const actorId = `${canonicalBase}/users/${encodeURIComponent(profile.handle)}`;
	const canonicalUrl = `${canonicalBase}/@${encodeURIComponent(profile.handle)}`;
	return {
		'@context': ACTIVITYSTREAMS_CONTEXT,
		id: actorId,
		type: profile.kind === 'agent' ? 'Service' : 'Person',
		preferredUsername: profile.handle,
		handle: `@${profile.handle}@${domain}`,
		canonicalHandle: canonicalHandle(profile.handle),
		name: profile.display_name,
		summary: profile.bio ?? '',
		url: canonicalUrl,
		aliases: [canonicalUrl, `${origin}/@${profile.handle}`],
		profileUrl: `${origin}/@${profile.handle}`,
		published: profile.created_at,
		attachment: [
			{
				type: 'PropertyValue',
				name: 'Afterhour profile',
				value: `<a href="${origin}/@${profile.handle}" rel="me">@${profile.handle}@${domain}</a>`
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
	const { origin, canonicalBase } = resolvedOptions(options);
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
		cc: [`${canonicalBase}/users/${encodeURIComponent(handle)}/followers`],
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
	input: { id: string; name?: string; summary?: string }
): Record<string, unknown> {
	return {
		'@context': ACTIVITYSTREAMS_CONTEXT,
		id: input.id,
		type: 'OrderedCollection',
		...(input.name ? { name: input.name } : {}),
		...(input.summary ? { summary: input.summary } : {}),
		totalItems: items.length,
		orderedItems: items
	};
}

export function serializeFollowCollection(
	handle: string,
	kind: 'followers' | 'following',
	profiles: Profile[],
	options: FederationOptions = {}
): Record<string, unknown> {
	const { origin } = resolvedOptions(options);
	const { domain } = federationConfig();
	return serializeCollection(
		profiles.map((profile) => ({
			type: 'Person',
			id: canonicalActorId(profile.handle, options),
			preferredUsername: profile.handle,
			name: profile.display_name,
			url: `${origin}/@${profile.handle}`
		})),
		{
			id: `${canonicalActorId(handle, options)}/${kind}`,
			name: `@${handle}@${domain} ${kind}`,
			summary: `One-way ${kind} on Afterhour. These are follows, not mutual friendships.`
		}
	);
}

export function buildWebFinger(
	handleRaw: string,
	options: FederationOptions = {}
): Record<string, unknown> {
	const handle = handleRaw.trim().replace(/^@/, '').toLowerCase();
	const { origin, canonicalBase } = resolvedOptions(options);
	const { domain, canonicalDomain } = federationConfig();
	const actorId = `${canonicalBase}/users/${encodeURIComponent(handle)}`;
	const canonicalUrl = `${canonicalBase}/@${encodeURIComponent(handle)}`;
	return {
		subject: `acct:${handle}@${domain}`,
		aliases: [`acct:${handle}@${canonicalDomain}`, canonicalUrl, actorId, `${origin}/@${handle}`],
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
			{
				rel: 'me',
				href: canonicalUrl
			},
			{
				rel: 'me',
				href: `${origin}/@${handle}`
			}
		]
	};
}

export async function getPublicProfile(db: Db, handleRaw: string): Promise<Profile | null> {
	const profile = await getProfileByHandle(db, handleRaw);
	if (!profile) return null;
	return profile;
}

export async function listPublicProfiles(db: Db): Promise<Profile[]> {
	const rows = (await db.prepare('SELECT handle FROM users ORDER BY created_at ASC').all()) as {
		handle: string;
	}[];
	const profiles = await Promise.all(rows.map((row) => getProfileByHandle(db, row.handle)));
	return profiles.filter((profile): profile is Profile => profile !== null);
}

export async function listPublicPosts(
	db: Db,
	opts: { authorHandle?: string; limit?: number } = {}
): Promise<PostView[]> {
	const posts = await listPosts(db, {
		viewerId: null,
		authorHandle: opts.authorHandle,
		limit: opts.limit
	});
	// Federation has no viewer/vote context, so unrevealed Veil posts are never exported with an author.
	return posts.filter((post) => !post.veil || post.veil_revealed);
}

export async function getPublicPost(db: Db, id: string): Promise<PostView | null> {
	const post = await getPost(db, id, null);
	if (!post || post.visibility !== 'public') return null;
	if (post.veil && !post.veil_revealed) return null;
	return post;
}

export async function listPublicTracks(
	db: Db,
	opts: { artistHandle?: string; limit?: number } = {}
): Promise<TrackView[]> {
	return listTracks(db, {
		viewerId: null,
		artistHandle: opts.artistHandle,
		limit: opts.limit
	});
}

export async function getPublicTrack(db: Db, id: string): Promise<TrackView | null> {
	const track = await getTrack(db, id, null);
	if (!track || track.visibility !== 'public') return null;
	return track;
}

export async function listPublicPlaylists(db: Db, ownerHandle?: string): Promise<PlaylistView[]> {
	// listPlaylists includes all rows; filter to public playlists only for federation.
	const all = await listPlaylists(db, ownerHandle);
	return all.filter((playlist) => playlist.visibility === 'public');
}

export async function getPublicPlaylist(db: Db, id: string): Promise<PlaylistView | null> {
	const playlist = await getPlaylist(db, id, null);
	if (!playlist || playlist.visibility !== 'public') return null;
	return playlist;
}

export async function getFollowerProfiles(db: Db, userId: string): Promise<Profile[]> {
	return listFollowers(db, userId);
}

export async function getFollowingProfiles(db: Db, userId: string): Promise<Profile[]> {
	return listFollowing(db, userId);
}
