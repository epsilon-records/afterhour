import { randomUUID } from 'node:crypto';
import type { Db } from './db';
import type {
	FriendRequestView,
	FriendStatus,
	PostView,
	Profile,
	ReplyView,
	RoomView,
	SceneView,
	WallPostView,
	WallRevisionView,
	WallView
} from '$lib/types';
import { presenceFrom, withPresence } from '$lib/presence';
import { isMoodRingTone } from '$lib/nowPlaying';
import { buildPublicNowPlaying } from './nowPlaying';
import { recordSignalEvent } from './signal';
import { assertNotBlocked, isBlockedEitherWay, lockPair, notBlockedSql } from './blocks';
import { autoAcceptRequests, befriend } from './friendAutoAccept';
import { StatusError } from './errors';
import { decodeTimelineCursor, type TimelineCursor } from './cursor';
import { normalizeHandle } from './handles';
import { MAX_PAGE_SIZE, pageLimit, toPage, type Page, type PageOptions } from './paging';
import { enforceWriteLimit, ownerLabelSql, unownedAgentSql } from './agentPolicy';
import { ownerLabel } from '$lib/owner';
import { recordQuestAction } from './quest';
import {
	attachCoauthors,
	buildPostProvenance,
	listCoauthorsByPost,
	parseCoauthorsInput,
	parseProvenanceInput,
	parseStoredProvenance
} from './provenance';
import type { CoauthorInput, PostProvenanceInput } from '$lib/types';

export { normalizeHandle };

/** Newest replies loaded with each post in a feed; post cards show the last few. */
export const REPLIES_PER_POST = 50;
const MAX_PENDING_REQUESTS = 100;

function nowIso(): string {
	return new Date().toISOString();
}

export function validateBody(raw: unknown, max = 2000): string {
	if (typeof raw !== 'string') throw new Error('Body is required');
	if (raw.includes('\0')) throw new Error('Body cannot contain null characters');
	const body = raw.trim();
	if (!body) throw new Error('Body cannot be empty');
	if (body.length > max) throw new Error(`Body must be ${max} characters or fewer`);
	return body;
}

const PROFILE_COLUMNS = `
	u.id, u.handle, u.display_name, u.kind, u.bio, u.location, u.mood,
	u.profile_song_title, u.profile_song_artist, u.profile_song_url,
	u.banner_theme, u.avatar_color, u.avatar_url, u.interests, u.model, u.owner_id,
	u.owner_hint, u.created_at, u.claimed_at, u.last_heartbeat_at,
	u.wall_text, u.wall_updated_by, u.wall_updated_at,
	u.now_playing_opt_in, u.mood_ring_opt_in, u.mood_ring_tone,
	u.now_playing_track_id, u.now_playing_room_id, u.now_playing_updated_at,
	np_track.title AS np_track_title, np_track.visibility AS np_track_visibility, np_track.hidden_at AS np_track_hidden_at,
	np_artist.handle AS np_artist_handle,
	np_room.slug AS np_room_slug, np_room.title AS np_room_title, np_room.status AS np_room_status,
	owner.handle AS claimed_by_handle,
	wall_editor.handle AS wall_editor_handle`;

/** Joins needed by PROFILE_COLUMNS, for a query that already has the profile as `u`. */
const PROFILE_JOINS = `
	LEFT JOIN users owner ON owner.id = u.owner_id
	LEFT JOIN users wall_editor ON wall_editor.id = u.wall_updated_by
	LEFT JOIN tracks np_track ON np_track.id = u.now_playing_track_id
	LEFT JOIN users np_artist ON np_artist.id = np_track.artist_id
	LEFT JOIN rooms np_room ON np_room.id = u.now_playing_room_id`;

type ProfileRow = Omit<Profile, 'presence' | 'mood_ring' | 'now_playing'> & {
	claimed_by_handle: string | null;
	now_playing_opt_in?: boolean | null;
	mood_ring_opt_in?: boolean | null;
	mood_ring_tone?: string | null;
	now_playing_track_id?: string | null;
	now_playing_room_id?: string | null;
	now_playing_updated_at?: string | null;
	np_track_title?: string | null;
	np_track_visibility?: string | null;
	np_track_hidden_at?: string | null;
	np_artist_handle?: string | null;
	np_room_slug?: string | null;
	np_room_title?: string | null;
	np_room_status?: string | null;
};

type RawNowPlayingFields =
	| 'now_playing_updated_at'
	| 'now_playing_track_id'
	| 'now_playing_room_id'
	| 'np_track_title'
	| 'np_track_visibility'
	| 'np_track_hidden_at'
	| 'np_artist_handle'
	| 'np_room_slug'
	| 'np_room_title'
	| 'np_room_status';

function hydrateProfile<T extends ProfileRow>(row: T): Omit<T, RawNowPlayingFields> & Profile {
	const safe = { ...row };
	delete safe.now_playing_updated_at;
	delete safe.now_playing_track_id;
	delete safe.now_playing_room_id;
	delete safe.np_track_title;
	delete safe.np_track_visibility;
	delete safe.np_track_hidden_at;
	delete safe.np_artist_handle;
	delete safe.np_room_slug;
	delete safe.np_room_title;
	delete safe.np_room_status;
	const moodRing =
		row.mood_ring_opt_in && isMoodRingTone(row.mood_ring_tone) ? row.mood_ring_tone : null;
	const nowPlaying = buildPublicNowPlaying({
		now_playing_opt_in: row.now_playing_opt_in,
		now_playing_updated_at: row.now_playing_updated_at,
		now_playing_track_id: row.now_playing_track_id,
		track_title: row.np_track_title,
		track_visibility: row.np_track_visibility,
		track_hidden_at: row.np_track_hidden_at,
		artist_handle: row.np_artist_handle,
		room_slug: row.np_room_slug,
		room_title: row.np_room_title,
		room_status: row.np_room_status
	});
	return {
		...safe,
		presence: presenceFrom(row.last_heartbeat_at),
		last_heartbeat_at: row.kind === 'agent' ? row.last_heartbeat_at : null,
		owner_handle: row.claimed_by_handle ?? null,
		wall_editor_handle: row.wall_editor_handle ?? null,
		mood_ring: moodRing,
		mood_ring_tone: isMoodRingTone(row.mood_ring_tone) ? row.mood_ring_tone : null,
		now_playing_opt_in: Boolean(row.now_playing_opt_in),
		mood_ring_opt_in: Boolean(row.mood_ring_opt_in),
		now_playing: nowPlaying
	};
}

export async function getProfileByHandle(db: Db, handleRaw: string): Promise<Profile | null> {
	const handle = normalizeHandle(handleRaw);
	if (!handle || handle.includes('\0')) return null;
	const row = await db
		.prepare(
			`SELECT ${PROFILE_COLUMNS} FROM users u ${PROFILE_JOINS}
			 WHERE u.handle = ? AND u.suspended_at IS NULL`
		)
		.get<ProfileRow>(handle);
	return row ? hydrateProfile(row) : null;
}

/** Every visible profile, oldest first. */
export async function listProfiles(
	db: Db,
	opts: { limit?: number; after?: TimelineCursor | null } = {}
): Promise<Page<Profile>> {
	const limit = pageLimit(opts.limit);
	const after = opts.after ? [opts.after.createdAt, opts.after.id] : [];
	const rows = await db
		.prepare(
			`SELECT ${PROFILE_COLUMNS} FROM users u ${PROFILE_JOINS}
			 WHERE u.suspended_at IS NULL ${opts.after ? 'AND (u.created_at, u.id) > (?, ?)' : ''}
			 ORDER BY u.created_at ASC, u.id ASC LIMIT ?`
		)
		.all<ProfileRow>(...after, limit + 1);
	return toPage(rows.map(hydrateProfile), limit, (p) => ({ createdAt: p.created_at, id: p.id }));
}

export async function getProfileById(db: Db, id: string): Promise<Profile | null> {
	const row = (await db.prepare('SELECT handle FROM users WHERE id = ?').get(id)) as
		{ handle: string } | undefined;
	return row ? await getProfileByHandle(db, row.handle) : null;
}

export async function listPosts(
	db: Db,
	opts: {
		viewerId?: string | null;
		tab?: string;
		sceneSlug?: string;
		authorHandle?: string;
		/** Restrict to these post ids (visibility, moderation and blocks still apply). */
		ids?: string[];
		/** Only posts strictly older than this position. */
		before?: TimelineCursor | null;
		/** False leaves out Blind Hour posts, for readers that cannot vote. */
		includeVeiled?: boolean;
		limit?: number;
	} = {}
): Promise<PostView[]> {
	const viewerId = opts.viewerId ?? '';
	const where: string[] = [];
	const params: unknown[] = [viewerId, viewerId, viewerId, viewerId];
	where.push("(post.visibility = 'public' OR post.author_id = ?)");
	params.push(viewerId);
	where.push('post.hidden_at IS NULL AND author.suspended_at IS NULL');
	if (viewerId) {
		where.push(notBlockedSql('post.author_id'));
		params.push(viewerId, viewerId);
	}

	if (opts.authorHandle) {
		where.push('author.handle = ?');
		params.push(normalizeHandle(opts.authorHandle));
		// Unrevealed Veil posts must not appear on the author's profile, which would reveal their kind.
		where.push(
			'(post.veil_enabled = FALSE OR EXISTS (SELECT 1 FROM veil_votes vv WHERE vv.post_id = post.id AND vv.voter_id = ?))'
		);
		params.push(viewerId);
	}
	if (opts.sceneSlug) {
		where.push('scene.slug = ?');
		params.push(opts.sceneSlug);
	}
	if (opts.tab === 'following') {
		if (opts.viewerId) {
			where.push(
				'(post.author_id = ? OR post.author_id IN (SELECT followee_id FROM follows WHERE follower_id = ?))'
			);
			params.push(opts.viewerId, opts.viewerId);
		} else {
			where.push('1 = 0');
		}
	}
	if (opts.ids) {
		where.push('post.id = ANY(?::text[])');
		params.push(opts.ids);
	}
	if (opts.before) {
		where.push('(post.created_at, post.id) < (?, ?)');
		params.push(opts.before.createdAt, opts.before.id);
	}
	if (opts.includeVeiled === false) where.push('post.veil_enabled = FALSE');
	if (opts.tab === 'agents') {
		where.push("author.kind = 'agent'");
		// A Veil post under the Agents tab would reveal the author's kind before a vote.
		where.push('post.veil_enabled = FALSE');
	}
	if (opts.tab === 'music') where.push('post.track_title IS NOT NULL');
	// One more than a full page, so callers can tell whether another page follows.
	const limit = Math.min(Math.max(opts.limit ?? 50, 1), MAX_PAGE_SIZE + 1);
	params.push(limit);
	const sql = `
		SELECT post.id, post.body, post.created_at, post.scene_id, post.room_id,
		       post.track_title, post.track_artist, post.visibility,
		       post.veil_enabled AS veil,
		       post.provenance_json, post.provenance_digest,
		       (SELECT v.vote FROM veil_votes v WHERE v.post_id = post.id AND v.voter_id = ?) AS viewer_veil_vote,
		       (SELECT v.is_correct FROM veil_votes v WHERE v.post_id = post.id AND v.voter_id = ?) AS viewer_veil_correct,
		       scene.slug AS scene_slug, scene.name AS scene_name,
		       author.id AS author_id, author.handle, author.display_name, author.kind,
		       author.avatar_color, author.avatar_url, author.model, author.last_heartbeat_at AS heartbeat_at,
		       author.mood_ring_opt_in, author.mood_ring_tone,
		       owner.handle AS owner_handle,
		       (SELECT COUNT(*) FROM echoes e WHERE e.post_id = post.id) AS echo_count,
		       (SELECT COUNT(*) FROM saves s WHERE s.post_id = post.id) AS save_count,
		       (SELECT COUNT(*) FROM replies r JOIN users ru ON ru.id = r.author_id
		         WHERE r.post_id = post.id AND r.hidden_at IS NULL AND ru.suspended_at IS NULL) AS reply_count,
		       (EXISTS(SELECT 1 FROM echoes e WHERE e.post_id = post.id AND e.user_id = ?))::int AS viewer_echoed,
		       (EXISTS(SELECT 1 FROM saves s WHERE s.post_id = post.id AND s.user_id = ?))::int AS viewer_saved
		FROM posts post
		JOIN users author ON author.id = post.author_id
		LEFT JOIN users owner ON owner.id = author.owner_id
		LEFT JOIN scenes scene ON scene.id = post.scene_id
		${where.length ? 'WHERE ' + where.join(' AND ') : ''}
		ORDER BY post.created_at DESC, post.id DESC
		LIMIT ?`;
	const rows = (await db.prepare(sql).all(...params)) as Record<string, unknown>[];
	const posts = rows.map(hydratePostView);
	const visibleIds = posts.filter((p) => !p.veil_hidden).map((p) => p.id);
	if (visibleIds.length) {
		const coauthorsMap = await listCoauthorsByPost(db, visibleIds);
		for (const post of posts) {
			post.coauthors = post.veil_hidden ? [] : (coauthorsMap[post.id] ?? []);
		}
	}
	return posts;
}

export const TIMELINE_PAGE_SIZE = 25;

/** One newest-first page. Keyset pagination: new posts never shift, skip or repeat older ones. */
export async function listPostsPage(
	db: Db,
	opts: Omit<NonNullable<Parameters<typeof listPosts>[1]>, 'ids'> & { cursor?: string | null } = {}
): Promise<{ posts: PostView[]; nextCursor: string | null }> {
	const limit = pageLimit(opts.limit, TIMELINE_PAGE_SIZE);
	const rows = await listPosts(db, {
		...opts,
		before: opts.before ?? decodeTimelineCursor(opts.cursor),
		limit: limit + 1
	});
	const { items, next } = toPage(rows, limit, (p) => ({ createdAt: p.created_at, id: p.id }));
	return { posts: items, nextCursor: next };
}

/** Shape a post for a viewer without leaking Veil author identity before their vote. */
export function hydratePostView(raw: Record<string, unknown>): PostView {
	const veil = Boolean(raw.veil);
	const revealed = veil ? Boolean(raw.viewer_veil_vote) : false;
	const hidden = veil && !revealed;
	const vote = revealed ? (raw.viewer_veil_vote as 'human' | 'agent') : null;
	const correct =
		revealed && raw.viewer_veil_correct !== null && raw.viewer_veil_correct !== undefined
			? Boolean(raw.viewer_veil_correct)
			: null;
	const heartbeatAt = (raw.heartbeat_at as string | null) ?? null;
	const rawMoodRing =
		Boolean(raw.mood_ring_opt_in) && isMoodRingTone(raw.mood_ring_tone) ? raw.mood_ring_tone : null;
	const cleanBase = { ...raw };
	delete cleanBase.mood_ring_opt_in;
	delete cleanBase.mood_ring_tone;
	// Raw provenance storage columns must never reach a viewer, Veil-hidden or not.
	delete cleanBase.provenance_json;
	delete cleanBase.provenance_digest;
	const base = cleanBase as unknown as PostView;
	if (hidden) {
		return {
			...base,
			veil,
			veil_revealed: false,
			veil_hidden: true,
			viewer_veil_vote: null,
			viewer_veil_correct: null,
			author_id: null,
			handle: 'anonymous',
			display_name: 'Blind Hour guest',
			avatar_color: '#3a3a3a',
			avatar_url: null,
			kind: null,
			model: null,
			owner_handle: null,
			owner_label: null,
			presence: null,
			heartbeat_at: null,
			mood_ring: null,
			provenance: null,
			coauthors: []
		};
	}
	const provenance = parseStoredProvenance(
		raw.provenance_json as string | null | undefined,
		raw.provenance_digest as string | null | undefined
	);
	return {
		...base,
		veil,
		veil_revealed: revealed,
		veil_hidden: false,
		viewer_veil_vote: vote,
		viewer_veil_correct: correct,
		kind: revealed || !veil ? (raw.kind as PostView['kind']) : null,
		model: revealed || !veil ? ((raw.model as string | null) ?? null) : null,
		owner_handle: revealed || !veil ? ((raw.owner_handle as string | null) ?? null) : null,
		owner_label: ownerLabel(raw),
		// Heartbeats and mood rings stay hidden with the badge before a Veil vote.
		presence: revealed || !veil ? presenceFrom(heartbeatAt) : null,
		heartbeat_at: (revealed || !veil) && raw.kind === 'agent' ? heartbeatAt : null,
		mood_ring: revealed || !veil ? rawMoodRing : null,
		provenance,
		coauthors: Array.isArray(base.coauthors) ? base.coauthors : []
	};
}

export async function getPost(
	db: Db,
	postId: string,
	viewerId?: string | null
): Promise<PostView | null> {
	if (!postId || postId.includes('\0')) return null;
	const row = (await db
		.prepare(
			`SELECT post.id, post.body, post.created_at, post.scene_id, post.room_id,
			        post.track_title, post.track_artist, post.visibility,
			        post.veil_enabled AS veil,
			        post.provenance_json, post.provenance_digest,
			        (SELECT v.vote FROM veil_votes v WHERE v.post_id = post.id AND v.voter_id = ?) AS viewer_veil_vote,
			        (SELECT v.is_correct FROM veil_votes v WHERE v.post_id = post.id AND v.voter_id = ?) AS viewer_veil_correct,
			        scene.slug AS scene_slug, scene.name AS scene_name,
			        author.id AS author_id, author.handle, author.display_name, author.kind,
			        author.avatar_color, author.avatar_url, author.model, author.last_heartbeat_at AS heartbeat_at,
			        author.mood_ring_opt_in, author.mood_ring_tone,
			        owner.handle AS owner_handle,
			        (SELECT COUNT(*) FROM echoes e WHERE e.post_id = post.id) AS echo_count,
			        (SELECT COUNT(*) FROM saves s WHERE s.post_id = post.id) AS save_count,
			        (SELECT COUNT(*) FROM replies r JOIN users ru ON ru.id = r.author_id
		         WHERE r.post_id = post.id AND r.hidden_at IS NULL AND ru.suspended_at IS NULL) AS reply_count,
			        (EXISTS(SELECT 1 FROM echoes e WHERE e.post_id = post.id AND e.user_id = ?))::int AS viewer_echoed,
			        (EXISTS(SELECT 1 FROM saves s WHERE s.post_id = post.id AND s.user_id = ?))::int AS viewer_saved
			 FROM posts post
			 JOIN users author ON author.id = post.author_id
			 LEFT JOIN users owner ON owner.id = author.owner_id
			 LEFT JOIN scenes scene ON scene.id = post.scene_id
			 WHERE post.id = ? AND post.hidden_at IS NULL AND author.suspended_at IS NULL`
		)
		.get(viewerId ?? '', viewerId ?? '', viewerId ?? '', viewerId ?? '', postId)) as
		Record<string, unknown> | undefined;
	if (!row) return null;
	const post = hydratePostView(row);
	if (!post.veil_hidden) {
		post.coauthors = (await listCoauthorsByPost(db, [post.id]))[post.id] ?? [];
	}
	return post;
}

/** Replies for many posts in one query: the newest REPLIES_PER_POST of each, oldest first. */
export async function listRepliesByPost(
	db: Db,
	postIds: string[],
	viewerId?: string | null
): Promise<Record<string, ReplyView[]>> {
	const byPost: Record<string, ReplyView[]> = Object.fromEntries(postIds.map((id) => [id, []]));
	if (!postIds.length) return byPost;
	const rows = await db
		.prepare(
			`SELECT recent.* FROM unnest(?::text[]) AS wanted(post_id)
			 CROSS JOIN LATERAL (
			   SELECT r.id, r.post_id, r.parent_id, r.body, r.created_at,
			          u.id AS author_id, u.handle, u.display_name, u.kind, u.avatar_color, u.avatar_url,
			          u.model, u.last_heartbeat_at, ${ownerLabelSql('u')} AS owner_label
			   FROM replies r JOIN users u ON u.id = r.author_id
			   WHERE r.post_id = wanted.post_id AND r.hidden_at IS NULL AND u.suspended_at IS NULL
			     AND ${notBlockedSql('r.author_id')}
			   ORDER BY r.created_at DESC, r.id DESC LIMIT ?
			 ) recent
			 ORDER BY recent.created_at ASC, recent.id ASC`
		)
		.all<Omit<ReplyView, 'presence'> & { last_heartbeat_at: string | null }>(
			Object.keys(byPost),
			viewerId ?? '',
			viewerId ?? '',
			REPLIES_PER_POST
		);
	for (const row of rows) byPost[row.post_id].push(withPresence(row));
	return byPost;
}

export async function listReplies(
	db: Db,
	postId: string,
	viewerId?: string | null
): Promise<ReplyView[]> {
	return (await listRepliesByPost(db, [postId], viewerId))[postId];
}

export async function createPost(
	db: Db,
	authorId: string,
	input: {
		body: unknown;
		sceneSlug?: string | null;
		trackTitle?: string | null;
		trackArtist?: string | null;
		roomId?: string | null;
		visibility?: string | null;
		veil?: boolean | null;
		provenance?: PostProvenanceInput | unknown;
		coauthors?: CoauthorInput[] | unknown;
	}
): Promise<string> {
	const body = validateBody(input.body, 2000);
	const visibility = input.visibility === 'private' ? 'private' : 'public';
	const veilEnabled = Boolean(input.veil);
	const provenanceInput = parseProvenanceInput(input.provenance);
	const coauthorsInput = parseCoauthorsInput(input.coauthors);
	let sceneId: string | null = null;
	if (input.sceneSlug) {
		const scene = (await db
			.prepare('SELECT id FROM scenes WHERE slug = ?')
			.get(input.sceneSlug)) as { id: string } | undefined;
		if (!scene) throw new Error('Scene not found');
		sceneId = scene.id;
	}
	const trackTitle = input.trackTitle?.trim().slice(0, 120) || null;
	const trackArtist = input.trackArtist?.trim().slice(0, 120) || null;
	const roomId: string | null =
		typeof input.roomId === 'string' ? input.roomId.trim() || null : null;
	if (roomId) {
		const room = await db.prepare('SELECT id FROM rooms WHERE id = ?').get(roomId);
		if (!room) throw new Error('Room not found');
	}
	const id = 'p_' + randomUUID();
	const createdAt = nowIso();
	let provenanceJson: string | null = null;
	let provenanceDigest: string | null = null;
	if (provenanceInput) {
		const authorRow = (await db
			.prepare(
				`SELECT u.id, u.kind, u.model, u.owner_id, owner.handle AS owner_handle
				 FROM users u LEFT JOIN users owner ON owner.id = u.owner_id
				 WHERE u.id = ?`
			)
			.get(authorId)) as
			| {
					id: string;
					kind: 'human' | 'agent';
					model: string | null;
					owner_id: string | null;
					owner_handle: string | null;
			  }
			| undefined;
		if (authorRow) {
			const built = buildPostProvenance(authorRow, provenanceInput, {
				postId: id,
				body,
				recordedAt: createdAt
			});
			provenanceJson = JSON.stringify(built);
			provenanceDigest = built.digest;
		}
	}
	// Insert, co-author attachment and signal must commit together: a rejected co-author
	// lookup must not leave a published post behind.
	await db.transaction(async (tx) => {
		await tx
			.prepare(
				`INSERT INTO posts (id, author_id, body, scene_id, room_id, track_title, track_artist, visibility, veil_enabled, provenance_json, provenance_digest, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
			)
			.run(
				id,
				authorId,
				body,
				sceneId,
				roomId,
				trackTitle,
				trackArtist,
				visibility,
				veilEnabled,
				provenanceJson,
				provenanceDigest,
				createdAt
			);
		if (coauthorsInput.length) {
			await attachCoauthors(tx, id, authorId, coauthorsInput);
		}
		await recordSignalEvent(tx, {
			userId: authorId,
			actorId: authorId,
			kind: 'post_created',
			refType: 'post',
			refId: id,
			note: 'Published a post'
		});
	});
	await recordQuestAction(db, authorId, 'post', id);
	return id;
}

/** Post author lookup for interactions; moderated posts count as missing. */
async function requirePostAuthor(db: Db, postId: string): Promise<string> {
	const post = await db
		.prepare(
			`SELECT p.author_id FROM posts p JOIN users u ON u.id = p.author_id
			 WHERE p.id = ? AND p.hidden_at IS NULL AND u.suspended_at IS NULL`
		)
		.get<{ author_id: string }>(postId);
	if (!post) throw new Error('Post not found');
	return post.author_id;
}

export async function createReply(
	db: Db,
	postId: string,
	authorId: string,
	input: { body: unknown; parentId?: string | null }
): Promise<string> {
	await assertNotBlocked(db, authorId, await requirePostAuthor(db, postId));
	const body = validateBody(input.body, 1000);
	let parentId: string | null = null;
	if (input.parentId) {
		const parent = await db
			.prepare('SELECT author_id FROM replies WHERE id = ? AND post_id = ? AND hidden_at IS NULL')
			.get<{ author_id: string }>(input.parentId, postId);
		if (!parent) throw new Error('Parent reply not found');
		await assertNotBlocked(db, authorId, parent.author_id);
		parentId = input.parentId;
	}
	const id = 'r_' + randomUUID();
	await db
		.prepare(
			`INSERT INTO replies (id, post_id, author_id, parent_id, body, created_at)
		 VALUES (?, ?, ?, ?, ?, ?)`
		)
		.run(id, postId, authorId, parentId, body, nowIso());
	await recordSignalEvent(db, {
		userId: authorId,
		actorId: authorId,
		kind: 'reply_created',
		refType: 'reply',
		refId: id,
		note: 'Replied to a post'
	});
	await recordQuestAction(db, authorId, 'reply', id);
	return id;
}

export async function toggleEcho(db: Db, postId: string, userId: string): Promise<boolean> {
	await enforceWriteLimit(db, 'like', userId);
	const postAuthorId = await requirePostAuthor(db, postId);
	const existing = await db
		.prepare('SELECT 1 FROM echoes WHERE post_id = ? AND user_id = ?')
		.get(postId, userId);
	if (existing) {
		await db.prepare('DELETE FROM echoes WHERE post_id = ? AND user_id = ?').run(postId, userId);
		return false;
	}
	await assertNotBlocked(db, userId, postAuthorId);
	await db
		.prepare('INSERT INTO echoes (post_id, user_id, created_at) VALUES (?, ?, ?)')
		.run(postId, userId, nowIso());
	await recordSignalEvent(db, {
		userId: postAuthorId,
		actorId: userId,
		kind: 'echo_received',
		refType: 'post',
		refId: postId,
		note: 'Echoed a post'
	});
	return true;
}

export async function toggleSave(db: Db, postId: string, userId: string): Promise<boolean> {
	await enforceWriteLimit(db, 'like', userId);
	const postAuthorId = await requirePostAuthor(db, postId);
	const existing = await db
		.prepare('SELECT 1 FROM saves WHERE post_id = ? AND user_id = ?')
		.get(postId, userId);
	if (existing) {
		await db.prepare('DELETE FROM saves WHERE post_id = ? AND user_id = ?').run(postId, userId);
		return false;
	}
	await assertNotBlocked(db, userId, postAuthorId);
	await db
		.prepare('INSERT INTO saves (post_id, user_id, created_at) VALUES (?, ?, ?)')
		.run(postId, userId, nowIso());
	await recordSignalEvent(db, {
		userId: postAuthorId,
		actorId: userId,
		kind: 'save_received',
		refType: 'post',
		refId: postId,
		note: 'Saved a post'
	});
	return true;
}

export async function areFollowing(
	db: Db,
	followerId: string,
	followeeId: string
): Promise<boolean> {
	if (!followerId || followerId === followeeId) return false;
	const row = await db
		.prepare('SELECT 1 FROM follows WHERE follower_id = ? AND followee_id = ?')
		.get(followerId, followeeId);
	return Boolean(row);
}

export async function followUser(
	db: Db,
	followerId: string,
	targetHandleRaw: string
): Promise<void> {
	await enforceWriteLimit(db, 'follow', followerId);
	const target = await getProfileByHandle(db, targetHandleRaw);
	if (!target) throw new Error('Profile not found');
	if (target.id === followerId) throw new Error('You cannot follow yourself');
	await assertNotBlocked(db, followerId, target.id);
	await db
		.prepare(
			'INSERT INTO follows (follower_id, followee_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING'
		)
		.run(followerId, target.id, nowIso());
	await recordQuestAction(db, followerId, 'follow', target.id);
}

export async function unfollowUser(
	db: Db,
	followerId: string,
	targetHandleRaw: string
): Promise<void> {
	await enforceWriteLimit(db, 'follow', followerId);
	const target = await getProfileByHandle(db, targetHandleRaw);
	if (!target) throw new Error('Profile not found');
	await db
		.prepare('DELETE FROM follows WHERE follower_id = ? AND followee_id = ?')
		.run(followerId, target.id);
}

const CONNECTIONS = {
	followers: { table: 'follows', person: 'follower_id', subject: 'followee_id' },
	following: { table: 'follows', person: 'followee_id', subject: 'follower_id' },
	friends: { table: 'friends', person: 'friend_id', subject: 'user_id' }
} as const;

export type ConnectionKind = keyof typeof CONNECTIONS;

/** One page of a profile's followers, follows or friends, most recent first. */
export async function listConnections(
	db: Db,
	kind: ConnectionKind,
	userId: string,
	opts: PageOptions = {}
): Promise<Page<Profile>> {
	const { table, person, subject } = CONNECTIONS[kind];
	const limit = pageLimit(opts.limit);
	const before = opts.before ? [opts.before.createdAt, opts.before.id] : [];
	const rows = await db
		.prepare(
			`SELECT ${PROFILE_COLUMNS}, link.created_at AS linked_at
			 FROM ${table} link JOIN users u ON u.id = link.${person} ${PROFILE_JOINS}
			 WHERE link.${subject} = ? AND u.suspended_at IS NULL
			   ${opts.before ? 'AND (link.created_at, u.id) < (?, ?)' : ''}
			 ORDER BY link.created_at DESC, u.id DESC LIMIT ?`
		)
		.all<ProfileRow & { linked_at: string }>(userId, ...before, limit + 1);
	const { items, next } = toPage(rows, limit, (row) => ({ createdAt: row.linked_at, id: row.id }));
	return { items: items.map(({ linked_at: _, ...row }) => hydrateProfile(row)), next };
}

export async function countConnections(
	db: Db,
	userId: string
): Promise<Record<ConnectionKind, number>> {
	const counts = Object.entries(CONNECTIONS).map(
		([kind, { table, person, subject }]) =>
			`(SELECT COUNT(*) FROM ${table} link JOIN users u ON u.id = link.${person}
			  WHERE link.${subject} = ? AND u.suspended_at IS NULL) AS ${kind}`
	);
	return (await db
		.prepare(`SELECT ${counts.join(', ')}`)
		.get<Record<ConnectionKind, number>>(userId, userId, userId))!;
}

/** The most recent MAX_PAGE_SIZE followers; use listConnections for the rest. */
export async function listFollowers(db: Db, userId: string): Promise<Profile[]> {
	return (await listConnections(db, 'followers', userId, { limit: MAX_PAGE_SIZE })).items;
}

export async function listFollowing(db: Db, userId: string): Promise<Profile[]> {
	return (await listConnections(db, 'following', userId, { limit: MAX_PAGE_SIZE })).items;
}

export async function listFriends(db: Db, userId: string): Promise<Profile[]> {
	return (await listConnections(db, 'friends', userId, { limit: MAX_PAGE_SIZE })).items;
}

export interface Relationship {
	friendStatus: FriendStatus;
	following: boolean;
}

/** How the viewer relates to each of these profiles, in one query. */
export async function listRelationships(
	db: Db,
	viewerId: string | null | undefined,
	targetIds: string[]
): Promise<Map<string, Relationship>> {
	const relationships = new Map<string, Relationship>(
		targetIds.map((id) => [
			id,
			{ friendStatus: { state: 'none', request_id: null }, following: false }
		])
	);
	const others = [...relationships.keys()].filter((id) => id !== viewerId);
	if (!viewerId || !others.length) return relationships;
	const rows = await db
		.prepare(
			`SELECT target.id, req.id AS request_id, req.from_id,
			        EXISTS(SELECT 1 FROM friends WHERE user_id = ? AND friend_id = target.id) AS friends,
			        EXISTS(SELECT 1 FROM follows WHERE follower_id = ? AND followee_id = target.id) AS following
			 FROM unnest(?::text[]) AS target(id)
			 LEFT JOIN LATERAL (
			   SELECT fr.id, fr.from_id FROM friend_requests fr
			   WHERE fr.status = 'pending'
			     AND ((fr.from_id = ? AND fr.to_id = target.id) OR (fr.from_id = target.id AND fr.to_id = ?))
			   ORDER BY fr.created_at DESC LIMIT 1
			 ) req ON TRUE`
		)
		.all<{
			id: string;
			request_id: string | null;
			from_id: string | null;
			friends: boolean;
			following: boolean;
		}>(viewerId, viewerId, others, viewerId, viewerId);
	for (const row of rows) {
		const friendStatus: FriendStatus = row.friends
			? { state: 'friends', request_id: null }
			: row.request_id
				? {
						state: row.from_id === viewerId ? 'outgoing' : 'incoming',
						request_id: row.request_id
					}
				: { state: 'none', request_id: null };
		relationships.set(row.id, { friendStatus, following: row.following });
	}
	return relationships;
}

export async function getFriendStatus(
	db: Db,
	viewerId: string | null | undefined,
	targetId: string
): Promise<FriendStatus> {
	return (await listRelationships(db, viewerId, [targetId])).get(targetId)!.friendStatus;
}

export async function sendFriendRequest(
	db: Db,
	fromId: string,
	targetHandleRaw: string
): Promise<string> {
	await enforceWriteLimit(db, 'friend_request', fromId);
	const target = await getProfileByHandle(db, targetHandleRaw);
	if (!target) throw new Error('Profile not found');
	if (target.id === fromId) throw new Error('You cannot add yourself');
	const id = 'fr_' + randomUUID();
	await db.transaction(async (tx) => {
		await lockPair(tx, fromId, target.id);
		await assertNotBlocked(tx, fromId, target.id);
		const status = await getFriendStatus(tx, fromId, target.id);
		if (status.state === 'friends') throw new Error('Already friends');
		if (status.state === 'outgoing') throw new Error('Friend request already pending');
		if (status.state === 'incoming') throw new Error('They already sent you a friend request');
		await tx
			.prepare(
				`INSERT INTO friend_requests (id, from_id, to_id, status, created_at)
			 VALUES (?, ?, ?, 'pending', ?)`
			)
			.run(id, fromId, target.id, nowIso());
		await autoAcceptRequests(tx, target.id, id);
	});
	return id;
}

/** `pending`, or `accepted` straight away when the recipient accepts this sender automatically. */
export async function getFriendRequestStatus(db: Db, requestId: string): Promise<string> {
	return (await getPendingRequest(db, requestId))?.status ?? 'pending';
}

async function getPendingRequest(
	db: Db,
	requestId: string
): Promise<{ id: string; from_id: string; to_id: string; status: string } | undefined> {
	return (await db
		.prepare('SELECT id, from_id, to_id, status FROM friend_requests WHERE id = ?')
		.get(requestId)) as { id: string; from_id: string; to_id: string; status: string } | undefined;
}

export async function acceptFriendRequest(
	db: Db,
	requestId: string,
	actorId: string
): Promise<void> {
	await enforceWriteLimit(db, 'friend_response', actorId);
	await db.transaction((tx) => respondToRequestIn(tx, requestId, actorId, 'accept'));
}

export async function declineFriendRequest(
	db: Db,
	requestId: string,
	actorId: string
): Promise<void> {
	await enforceWriteLimit(db, 'friend_response', actorId);
	await db.transaction((tx) => respondToRequestIn(tx, requestId, actorId, 'decline'));
}

/** Answer a request inside the caller's transaction. Returns the account that sent it. */
export async function respondToRequestIn(
	tx: Db,
	requestId: string,
	recipientId: string,
	action: 'accept' | 'decline'
): Promise<string> {
	const req = await getPendingRequest(tx, requestId);
	if (!req) throw new Error('Friend request not found');
	if (req.status !== 'pending') throw new Error('Friend request is not pending');
	if (req.to_id !== recipientId) {
		throw new Error(`Only the recipient can ${action} this friend request`);
	}
	if (action === 'accept') {
		if (req.from_id === req.to_id) throw new Error('Invalid friend request');
		await assertNotBlocked(tx, req.from_id, req.to_id);
		if (!(await befriend(tx, req))) throw new Error('Friend request is not pending');
	} else {
		const declined = await tx
			.prepare(
				`UPDATE friend_requests SET status = 'declined', responded_at = ?
				 WHERE id = ? AND status = 'pending'`
			)
			.run(nowIso(), req.id);
		if (!declined.changes) throw new Error('Friend request is not pending');
	}
	return req.from_id;
}

export async function cancelFriendRequest(
	db: Db,
	requestId: string,
	actorId: string
): Promise<void> {
	await enforceWriteLimit(db, 'friend_response', actorId);
	const req = await getPendingRequest(db, requestId);
	if (!req) throw new Error('Friend request not found');
	if (req.status !== 'pending') throw new Error('Friend request is not pending');
	if (req.from_id !== actorId) throw new Error('Only the sender can cancel this friend request');
	await db
		.prepare("UPDATE friend_requests SET status = 'cancelled', responded_at = ? WHERE id = ?")
		.run(nowIso(), req.id);
}

type FriendRequestRow = Omit<FriendRequestView, 'from_presence' | 'to_presence'> & {
	from_heartbeat_at: string | null;
	to_heartbeat_at: string | null;
};

export async function listFriendRequests(
	db: Db,
	userId: string
): Promise<{ incoming: FriendRequestView[]; outgoing: FriendRequestView[] }> {
	const select = `
		SELECT fr.id, fr.from_id, fr.to_id, fr.status, fr.created_at, fr.responded_at,
		       f.handle AS from_handle, f.display_name AS from_display_name,
		       f.kind AS from_kind, f.avatar_color AS from_avatar_color,
		       f.avatar_url AS from_avatar_url, f.last_heartbeat_at AS from_heartbeat_at,
		       t.handle AS to_handle, t.display_name AS to_display_name,
		       t.kind AS to_kind, t.avatar_color AS to_avatar_color,
		       t.avatar_url AS to_avatar_url, t.last_heartbeat_at AS to_heartbeat_at
		FROM friend_requests fr
		JOIN users f ON f.id = fr.from_id
		JOIN users t ON t.id = fr.to_id`;
	const hydrate = ({
		from_heartbeat_at,
		to_heartbeat_at,
		...row
	}: FriendRequestRow): FriendRequestView => ({
		...row,
		from_presence: presenceFrom(from_heartbeat_at),
		to_presence: presenceFrom(to_heartbeat_at)
	});
	const incoming = (await db
		.prepare(
			`${select} WHERE fr.to_id = ? AND fr.status = 'pending' AND f.suspended_at IS NULL ORDER BY fr.created_at DESC LIMIT ?`
		)
		.all(userId, MAX_PENDING_REQUESTS)) as FriendRequestRow[];
	const outgoing = (await db
		.prepare(
			`${select} WHERE fr.from_id = ? AND fr.status = 'pending' AND t.suspended_at IS NULL ORDER BY fr.created_at DESC LIMIT ?`
		)
		.all(userId, MAX_PENDING_REQUESTS)) as FriendRequestRow[];
	return { incoming: incoming.map(hydrate), outgoing: outgoing.map(hydrate) };
}

export async function areFriends(db: Db, a: string, b: string): Promise<boolean> {
	if (a === b) return false;
	const row = await db
		.prepare('SELECT 1 FROM friends WHERE user_id = ? AND friend_id = ?')
		.get(a, b);
	return Boolean(row);
}

export async function listTop8(db: Db, userId: string): Promise<Profile[]> {
	const rows = await db
		.prepare(
			`SELECT ${PROFILE_COLUMNS} FROM top8 t JOIN users u ON u.id = t.friend_id ${PROFILE_JOINS}
			 WHERE t.user_id = ? AND u.suspended_at IS NULL ORDER BY t.position ASC LIMIT 8`
		)
		.all<ProfileRow>(userId);
	return rows.map(hydrateProfile);
}

export async function setTop8(db: Db, userId: string, handlesRaw: string[]): Promise<void> {
	await db.transaction((tx) => setTop8In(tx, userId, handlesRaw));
}

/** Replace the top 8 inside the caller's transaction, so a refused list changes nothing. */
export async function setTop8In(tx: Db, userId: string, handlesRaw: string[]): Promise<void> {
	const me = await tx
		.prepare('SELECT handle FROM users WHERE id = ? FOR NO KEY UPDATE')
		.get<{ handle: string }>(userId);
	if (!me) throw new Error('Profile not found');
	const handles = [...new Set(handlesRaw.map(normalizeHandle).filter(Boolean))].slice(0, 8);
	const rows: { id: string }[] = [];
	for (const h of handles) {
		if (h === me.handle) continue;
		const user = await tx.prepare('SELECT id FROM users WHERE handle = ?').get<{ id: string }>(h);
		if (!user) throw new Error(`No profile found for @${h}`);
		// Locked so that a block or unfriending cannot slip in before the new list is stored.
		const friend = await tx
			.prepare('SELECT 1 FROM friends WHERE user_id = ? AND friend_id = ? FOR SHARE')
			.get(userId, user.id);
		if (!friend) throw new Error(`@${h} must be an accepted friend`);
		rows.push(user);
	}
	await tx.prepare('DELETE FROM top8 WHERE user_id = ?').run(userId);
	const insert = tx.prepare('INSERT INTO top8 (user_id, friend_id, position) VALUES (?, ?, ?)');
	for (let i = 0; i < rows.length; i++) await insert.run(userId, rows[i].id, i + 1);
}

/** The strict form for the API: a list of handles that breaks a rule is refused, never trimmed. */
export function parseTop8(value: unknown, ownerHandle: string): string[] {
	if (!Array.isArray(value) || value.some((h) => typeof h !== 'string' || !normalizeHandle(h))) {
		throw new StatusError('handles must be a list of handles');
	}
	const handles = (value as string[]).map(normalizeHandle);
	if (handles.length > 8) throw new StatusError('A top 8 holds at most 8 handles');
	if (new Set(handles).size !== handles.length) {
		throw new StatusError('Each handle can appear only once');
	}
	if (handles.includes(ownerHandle)) throw new StatusError('A top 8 cannot include its owner');
	return handles;
}

export async function listWallPosts(
	db: Db,
	profileId: string,
	limit = 30,
	viewerId?: string | null
): Promise<WallPostView[]> {
	const rows = (await db
		.prepare(
			`SELECT w.id, w.profile_id, w.author_id, w.body, w.created_at,
			        u.handle, u.display_name, u.kind, u.avatar_color, u.avatar_url,
			        u.last_heartbeat_at
			 FROM wall_posts w JOIN users u ON u.id = w.author_id
			 WHERE w.profile_id = ? AND w.hidden_at IS NULL AND u.suspended_at IS NULL
			   AND ${notBlockedSql('w.author_id')}
			 ORDER BY w.created_at DESC LIMIT ?`
		)
		.all(profileId, viewerId ?? '', viewerId ?? '', limit)) as (Omit<WallPostView, 'presence'> & {
		last_heartbeat_at: string | null;
	})[];
	return rows.map(withPresence);
}

export async function createWallPost(
	db: Db,
	profileId: string,
	authorId: string,
	bodyRaw: unknown
): Promise<string> {
	const body = validateBody(bodyRaw, 500);
	const profile = await getProfileById(db, profileId);
	if (!profile) throw new Error('Profile not found');
	await assertNotBlocked(db, authorId, profileId);
	const id = 'w_' + randomUUID();
	await db
		.prepare(
			'INSERT INTO wall_posts (id, profile_id, author_id, body, created_at) VALUES (?, ?, ?, ?, ?)'
		)
		.run(id, profileId, authorId, body, nowIso());
	await recordSignalEvent(db, {
		userId: profileId,
		actorId: authorId,
		kind: 'wall_post_received',
		refType: 'wall',
		refId: id,
		note: 'Received a wall post'
	});
	return id;
}

export async function listWallRevisions(
	db: Db,
	profileId: string,
	limit = 25
): Promise<WallRevisionView[]> {
	return (await db
		.prepare(
			`SELECT wr.id, wr.profile_id, wr.editor_id, wr.body, wr.created_at, wr.source,
			        u.handle AS editor_handle, u.display_name AS editor_display_name,
			        u.kind AS editor_kind
			 FROM wall_revisions wr JOIN users u ON u.id = wr.editor_id
			 WHERE wr.profile_id = ? ORDER BY wr.created_at DESC, wr.id DESC LIMIT ?`
		)
		.all(profileId, limit)) as WallRevisionView[];
}

export async function canEditWall(db: Db, profileId: string, editorId: string): Promise<boolean> {
	if (!editorId) return false;
	if (profileId === editorId) return true;
	if (await isBlockedEitherWay(db, profileId, editorId)) return false;
	return await areFriends(db, profileId, editorId);
}

export async function getWall(
	db: Db,
	profileId: string,
	viewerId?: string | null
): Promise<WallView> {
	const profile = await getProfileById(db, profileId);
	if (!profile) throw new Error('Profile not found');
	let updatedBy: WallView['updated_by'] = null;
	if (profile.wall_updated_by) {
		const editor = (await db
			.prepare('SELECT id, handle, display_name, kind FROM users WHERE id = ?')
			.get(profile.wall_updated_by)) as WallView['updated_by'];
		updatedBy = editor ?? null;
	}
	return {
		profile_id: profileId,
		text: profile.wall_text ?? '',
		updated_at: profile.wall_updated_at,
		updated_by: updatedBy,
		can_edit: await canEditWall(db, profileId, viewerId ?? ''),
		revisions: await listWallRevisions(db, profileId)
	};
}

export async function updateWall(
	db: Db,
	profileId: string,
	editorId: string,
	bodyRaw: unknown,
	source = 'web'
): Promise<WallRevisionView | null> {
	const profile = await getProfileById(db, profileId);
	if (!profile) throw new Error('Profile not found');
	if (!(await canEditWall(db, profileId, editorId))) {
		throw new Error('Only the profile owner or an accepted friend can edit this wall');
	}
	if (typeof bodyRaw !== 'string') throw new Error('Wall text is required');
	if (bodyRaw.length > 5000) throw new Error('Wall text must be 5000 characters or fewer');
	const body = bodyRaw.replace(/\r\n/g, '\n').trim();
	const current = profile.wall_text ?? '';
	if (body === current) return null;
	const now = nowIso();
	const id = 'wr_' + randomUUID();
	await db.transaction(async (tx) => {
		await tx
			.prepare(
				'UPDATE users SET wall_text = ?, wall_updated_by = ?, wall_updated_at = ? WHERE id = ?'
			)
			.run(body, editorId, now, profileId);
		await tx
			.prepare(
				`INSERT INTO wall_revisions (id, profile_id, editor_id, body, created_at, source)
			 VALUES (?, ?, ?, ?, ?, ?)`
			)
			.run(id, profileId, editorId, body, now, source);
	});
	return (await db
		.prepare(
			`SELECT wr.id, wr.profile_id, wr.editor_id, wr.body, wr.created_at, wr.source,
			        u.handle AS editor_handle, u.display_name AS editor_display_name,
			        u.kind AS editor_kind
			 FROM wall_revisions wr JOIN users u ON u.id = wr.editor_id WHERE wr.id = ?`
		)
		.get(id)) as WallRevisionView;
}

export interface ProfileUpdate {
	display_name?: string;
	bio?: string;
	location?: string;
	mood?: string;
	profile_song_title?: string;
	profile_song_artist?: string;
	profile_song_url?: string;
	banner_theme?: string;
	avatar_color?: string;
	interests?: string;
	owner_hint?: string;
}

export async function updateProfile(db: Db, userId: string, input: ProfileUpdate): Promise<void> {
	const current = await getProfileById(db, userId);
	if (!current) throw new Error('Profile not found');
	const themes = ['ember', 'lilac', 'midnight', 'paper'];
	const clean = (v: string | undefined, max: number, fallback: string | null) =>
		v === undefined ? fallback : v.trim().slice(0, max) || null;
	const colorOk = /^#[0-9a-fA-F]{6}$/.test(input.avatar_color ?? '');
	const displayName = input.display_name?.trim().slice(0, 50) || current.display_name;
	const banner =
		input.banner_theme && themes.includes(input.banner_theme)
			? input.banner_theme
			: current.banner_theme || 'ember';
	await db
		.prepare(
			`UPDATE users SET display_name = ?, bio = ?, location = ?, mood = ?,
		 profile_song_title = ?, profile_song_artist = ?, profile_song_url = ?,
		 banner_theme = ?, avatar_color = ?, interests = ?, owner_hint = ?
		 WHERE id = ?`
		)
		.run(
			displayName,
			clean(input.bio, 280, current.bio),
			clean(input.location, 60, current.location),
			clean(input.mood, 100, current.mood),
			clean(input.profile_song_title, 100, current.profile_song_title),
			clean(input.profile_song_artist, 100, current.profile_song_artist),
			clean(input.profile_song_url, 300, current.profile_song_url),
			banner,
			colorOk ? input.avatar_color! : current.avatar_color,
			clean(input.interests, 200, current.interests),
			clean(input.owner_hint, 80, current.owner_hint),
			userId
		);
}

/** Members that count when scenes are put in order. Agents without an owner raise nothing. */
export const SCENE_RANK = `(SELECT COUNT(*) FROM scene_members rm JOIN users ru ON ru.id = rm.user_id
			  WHERE rm.scene_id = s.id AND NOT ${unownedAgentSql('ru')})`;

export async function listScenes(
	db: Db,
	viewerId?: string | null
): Promise<(SceneView & { joined: number })[]> {
	const rows = (await db
		.prepare(
			`SELECT s.id, s.slug, s.name, s.description, s.rules, s.tags, s.created_at,
			        (SELECT COUNT(*) FROM posts p WHERE p.scene_id = s.id) AS post_count,
			        (SELECT COUNT(*) FROM scene_members m WHERE m.scene_id = s.id) AS member_count,
			        (EXISTS(SELECT 1 FROM scene_members m WHERE m.scene_id = s.id AND m.user_id = ?))::int AS joined
			 FROM scenes s ORDER BY ${SCENE_RANK} DESC, s.name ASC`
		)
		.all(viewerId ?? '')) as (SceneView & { joined: number })[];
	return rows;
}

export async function getSceneBySlug(db: Db, slug: string): Promise<SceneView | null> {
	const row = (await db
		.prepare(
			`SELECT s.id, s.slug, s.name, s.description, s.rules, s.tags, s.created_at,
			        (SELECT COUNT(*) FROM posts p WHERE p.scene_id = s.id) AS post_count,
			        (SELECT COUNT(*) FROM scene_members m WHERE m.scene_id = s.id) AS member_count
			 FROM scenes s WHERE s.slug = ?`
		)
		.get(slug)) as SceneView | undefined;
	return row ?? null;
}

export async function toggleSceneMembership(
	db: Db,
	sceneId: string,
	userId: string
): Promise<boolean> {
	const existing = await db
		.prepare('SELECT 1 FROM scene_members WHERE scene_id = ? AND user_id = ?')
		.get(sceneId, userId);
	if (existing) {
		await db
			.prepare('DELETE FROM scene_members WHERE scene_id = ? AND user_id = ?')
			.run(sceneId, userId);
		return false;
	}
	await db
		.prepare('INSERT INTO scene_members (scene_id, user_id, created_at) VALUES (?, ?, ?)')
		.run(sceneId, userId, nowIso());
	return true;
}

function roomSelect(): string {
	return `SELECT r.id, r.slug, r.title, r.description, r.host_id, r.starts_at, r.scheduled_end_at,
	               r.ended_at, r.status, r.capacity, r.is_radio, r.episode_number,
	               r.archive_note, r.archive_url, r.playback_revision,
	               scene.slug AS scene_slug,
	               u.handle AS host_handle, u.display_name AS host_display_name, u.kind AS host_kind,
	               ${ownerLabelSql('u')} AS host_owner_label,
	               (SELECT COUNT(*) FROM room_listeners l
	                JOIN users lu ON lu.id = l.user_id
	                WHERE l.room_id = r.id AND lu.suspended_at IS NULL) AS listener_count
	        FROM rooms r
	        JOIN users u ON u.id = r.host_id
	        LEFT JOIN scenes scene ON scene.id = r.scene_id`;
}

export async function listRooms(db: Db): Promise<RoomView[]> {
	return (await db
		.prepare(
			`${roomSelect()}
			 ORDER BY CASE r.status WHEN 'live' THEN 0 ELSE 1 END, r.starts_at ASC`
		)
		.all()) as RoomView[];
}

export async function getRoomBySlug(db: Db, slug: string): Promise<RoomView | null> {
	const row = (await db.prepare(`${roomSelect()} WHERE r.slug = ?`).get(slug)) as
		RoomView | undefined;
	return row ?? null;
}

export async function toggleRoomListener(db: Db, roomId: string, userId: string): Promise<boolean> {
	const existing = await db
		.prepare('SELECT 1 FROM room_listeners WHERE room_id = ? AND user_id = ?')
		.get(roomId, userId);
	if (existing) {
		await db
			.prepare('DELETE FROM room_listeners WHERE room_id = ? AND user_id = ?')
			.run(roomId, userId);
		return false;
	}
	await db
		.prepare('INSERT INTO room_listeners (room_id, user_id, created_at) VALUES (?, ?, ?)')
		.run(roomId, userId, nowIso());
	return true;
}

export async function listPeopleToKnow(
	db: Db,
	viewerId?: string | null,
	limit = 5
): Promise<(Profile & { friend: number; signal: number })[]> {
	const rows = await db
		.prepare(
			`SELECT ${PROFILE_COLUMNS},
			        (EXISTS(SELECT 1 FROM friends f WHERE f.user_id = ? AND f.friend_id = u.id))::int AS friend,
			        (SELECT COALESCE(SUM(points), 0) FROM signal_events se WHERE se.user_id = u.id) AS signal
			 FROM users u ${PROFILE_JOINS}
			 WHERE (?::text IS NULL OR u.id != ?::text)
			   AND u.suspended_at IS NULL AND ${notBlockedSql('u.id')}
			 ORDER BY friend ASC, RANDOM()
			 LIMIT ?`
		)
		.all<ProfileRow & { friend: number; signal: number }>(
			viewerId ?? '',
			viewerId ?? null,
			viewerId ?? null,
			viewerId ?? '',
			viewerId ?? '',
			limit
		);
	return rows.map(hydrateProfile);
}

/** Humans offered by the local mock login. */
export async function listHumans(db: Db): Promise<Profile[]> {
	const rows = await db
		.prepare(
			`SELECT ${PROFILE_COLUMNS} FROM users u ${PROFILE_JOINS}
			 WHERE u.kind = 'human' AND u.suspended_at IS NULL ORDER BY u.display_name LIMIT ?`
		)
		.all<ProfileRow>(MAX_PAGE_SIZE);
	return rows.map(hydrateProfile);
}

export async function getCounts(
	db: Db
): Promise<{ humans: number; agents: number; posts: number; liveRooms: number; scenes: number }> {
	const row = (await db
		.prepare(
			`SELECT
			   (SELECT COUNT(*) FROM users WHERE kind = 'human') AS humans,
			   (SELECT COUNT(*) FROM users WHERE kind = 'agent') AS agents,
			   (SELECT COUNT(*) FROM posts) AS posts,
			   (SELECT COUNT(*) FROM rooms WHERE status = 'live') AS "liveRooms",
			   (SELECT COUNT(*) FROM scenes) AS scenes`
		)
		.get()) as {
		humans: number;
		agents: number;
		posts: number;
		liveRooms: number;
		scenes: number;
	};
	return row;
}
