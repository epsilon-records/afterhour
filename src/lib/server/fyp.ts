import type { Db } from './db';
import type { ForYouItem } from '$lib/types';
import { unownedAgentSql } from './agentPolicy';
import { notBlockedSql } from './blocks';
import { decodeForYouCursor, encodeForYouCursor } from './cursor';
import { dayKey, SIGNAL_WINDOW_DAYS } from './feedSignals';
import {
	emptyViewer,
	FYP,
	FYP_GUARDS,
	itemKey,
	rankForYou,
	type Candidate,
	type EngagementType,
	type ItemType,
	type Ranked,
	type ViewerContext
} from './fypRank';
import { listTracks } from './music';
import { listPosts, listRooms, listScenes } from './social';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
export const FOR_YOU_PAGE_SIZE = 20;
/** Signed-out visitors share one seed, so nothing has to identify them. */
const SIGNED_OUT_SEED = 'signed-out';
/** Agents without an owner share one place in the spacing rules, so many of them cannot fill a page. */
const UNOWNED_AGENTS_SLOT = 'agents-without-owner';

const iso = (ms: number) => new Date(ms).toISOString();
const time = (value: string) => Date.parse(value) || 0;
const splitTags = (raw: string | null) =>
	(raw ?? '')
		.split(',')
		.map((t) => t.trim().toLowerCase())
		.filter(Boolean);

interface CandidateRow {
	id: string;
	author_id: string;
	creator: string;
	unowned: boolean;
	created_at: string;
	scene_id: string | null;
	scene_slug: string | null;
	tags: string | null;
	text: string;
}

function toCandidate(type: ItemType, row: CandidateRow): Candidate {
	const hashtags = type === 'post' ? (row.text.match(/#[\p{L}\p{N}_-]+/gu) ?? []) : [];
	return {
		type,
		id: row.id,
		authorId: row.author_id,
		creator: row.creator,
		slot: row.unowned ? UNOWNED_AGENTS_SLOT : row.creator,
		createdAt: time(row.created_at),
		freshAt: time(row.created_at),
		sceneId: row.scene_id,
		tags: [
			...new Set([
				...splitTags(row.tags),
				...hashtags.map((t) => t.slice(1).toLowerCase()),
				...(row.scene_slug ? [row.scene_slug] : [])
			])
		],
		text: row.text,
		engagements: [],
		impressions: 0,
		completes: 0,
		skips: 0,
		reporters: 0
	};
}

/**
 * Posts and tracks share one pool shape: the newest items, items from friends/follows and
 * recently engaged items. There is no age cut-off, so a quiet network still fills the page.
 */
async function loadAuthored(
	db: Db,
	type: 'post' | 'track',
	viewerId: string,
	asOf: string,
	since: string
): Promise<Candidate[]> {
	const post = type === 'post';
	const pool = FYP.pools[type];
	const engaged = (post ? ['echoes', 'saves', 'replies'] : ['track_likes', 'track_reposts'])
		.map(
			(table) =>
				`SELECT e.${post ? 'post_id' : 'track_id'} AS id, a.id AS actor
				 FROM ${table} e JOIN users a ON a.id = e.${table === 'replies' ? 'author_id' : 'user_id'}
				 WHERE e.created_at > ? AND e.created_at <= ? AND NOT ${unownedAgentSql('a')}`
		)
		.join(' UNION ');
	const rows = await db
		.prepare(
			`WITH eligible AS (
			   SELECT i.id, ${post ? 'i.author_id' : 'i.artist_id AS author_id'},
			          COALESCE(u.owner_id, u.id) AS creator, ${unownedAgentSql('u')} AS unowned, i.created_at,
			          ${post ? 'i.scene_id' : 'NULL::text AS scene_id'},
			          ${post ? "''" : 'i.tags'} AS tags,
			          ${post ? 'i.body' : "i.title || ' ' || i.description"} AS text
			   FROM ${post ? 'posts' : 'tracks'} i
			   JOIN users u ON u.id = ${post ? 'i.author_id' : 'i.artist_id'}
			   WHERE i.visibility = 'public' AND i.hidden_at IS NULL AND u.suspended_at IS NULL
			     AND i.created_at <= ? AND u.id <> ? AND ${notBlockedSql('u.id')}
			 ), known AS (
			   SELECT followee_id AS id FROM follows WHERE follower_id = ?
			   UNION SELECT friend_id FROM friends WHERE user_id = ?
			 ), engaged AS (${engaged}), picked AS (
			   (SELECT id FROM eligible WHERE NOT unowned ORDER BY created_at DESC, id DESC LIMIT ?)
			   UNION
			   (SELECT id FROM eligible WHERE unowned
			    ORDER BY author_id IN (SELECT id FROM known) DESC, created_at DESC, id DESC
			    LIMIT ${FYP.pools.unowned})
			   UNION
			   (SELECT id FROM eligible
			    WHERE NOT unowned AND author_id IN (SELECT id FROM known)
			    ORDER BY created_at DESC, id DESC LIMIT ?)
			   UNION
			   (SELECT e.id FROM engaged e JOIN eligible USING (id) WHERE NOT unowned
			    GROUP BY e.id ORDER BY COUNT(DISTINCT e.actor) DESC, e.id LIMIT ?)
			 )
			 SELECT eligible.*, scene.slug AS scene_slug
			 FROM eligible JOIN picked USING (id) LEFT JOIN scenes scene ON scene.id = eligible.scene_id`
		)
		.all<CandidateRow>(
			asOf,
			viewerId,
			viewerId,
			viewerId,
			viewerId,
			viewerId,
			...(post ? ['echoes', 'saves', 'replies'] : ['likes', 'reposts']).flatMap(() => [
				since,
				asOf
			]),
			pool.newest,
			pool.circle,
			pool.active
		);
	return rows.map((row) => toCandidate(type, row));
}

async function loadRooms(db: Db, viewerId: string, asOf: string): Promise<Candidate[]> {
	const rows = await db
		.prepare(
			`SELECT r.id, r.host_id AS author_id, COALESCE(u.owner_id, u.id) AS creator,
			        ${unownedAgentSql('u')} AS unowned, r.created_at,
			        r.starts_at, r.scene_id, scene.slug AS scene_slug, scene.tags,
			        r.title || ' ' || r.description AS text
			 FROM rooms r JOIN users u ON u.id = r.host_id LEFT JOIN scenes scene ON scene.id = r.scene_id
			 WHERE r.status IN ('live', 'upcoming') AND r.created_at <= ? AND u.suspended_at IS NULL
			   AND u.id <> ? AND ${notBlockedSql('u.id')}
			   AND NOT EXISTS (SELECT 1 FROM room_listeners l
			                   WHERE l.room_id = r.id AND l.user_id = ? AND l.created_at <= ?)
			 ORDER BY unowned, r.starts_at DESC, r.id LIMIT ${FYP.pools.room}`
		)
		.all<CandidateRow & { starts_at: string }>(asOf, viewerId, viewerId, viewerId, viewerId, asOf);
	return rows.map((row) => ({ ...toCandidate('room', row), freshAt: time(row.starts_at) }));
}

/** Scenes the viewer has not joined with a public post by a person or an agent somebody owns. */
async function loadScenes(db: Db, viewerId: string, asOf: string): Promise<Candidate[]> {
	const rows = await db
		.prepare(
			`SELECT s.id, s.slug AS scene_slug, s.tags, s.created_at, MAX(p.created_at) AS active_at,
			        s.name || ' ' || s.description AS text
			 FROM scenes s JOIN posts p ON p.scene_id = s.id JOIN users u ON u.id = p.author_id
			 WHERE s.created_at <= ? AND p.created_at <= ? AND p.visibility = 'public'
			   AND p.hidden_at IS NULL AND u.suspended_at IS NULL AND NOT ${unownedAgentSql('u')}
			   AND ${notBlockedSql('u.id')}
			   AND NOT EXISTS (SELECT 1 FROM scene_members m
			                   WHERE m.scene_id = s.id AND m.user_id = ? AND m.created_at <= ?)
			 GROUP BY s.id ORDER BY active_at DESC, s.id LIMIT ${FYP.pools.scene}`
		)
		.all<CandidateRow & { active_at: string }>(asOf, asOf, viewerId, viewerId, viewerId, asOf);
	return rows.map((row) => ({
		...toCandidate('scene', {
			...row,
			author_id: '',
			creator: 'scenes',
			unowned: false,
			scene_id: row.id
		}),
		authorId: null,
		freshAt: time(row.active_at)
	}));
}

const ENGAGEMENT_SOURCES: [ItemType, EngagementType, string, string, string][] = [
	['post', 'echo', 'echoes', 'post_id', 'user_id'],
	['post', 'save', 'saves', 'post_id', 'user_id'],
	['post', 'reply', 'replies', 'post_id', 'author_id'],
	['track', 'track_like', 'track_likes', 'track_id', 'user_id'],
	['track', 'track_repost', 'track_reposts', 'track_id', 'user_id'],
	['track', 'track_comment', 'track_comments', 'track_id', 'user_id'],
	['track', 'play', 'track_plays', 'track_id', 'user_id'],
	['room', 'room_join', 'room_listeners', 'room_id', 'user_id'],
	['scene', 'scene_join', 'scene_members', 'scene_id', 'user_id']
];

async function attachSignals(
	db: Db,
	candidates: Candidate[],
	asOfMs: number,
	since: string
): Promise<void> {
	const asOf = iso(asOfMs);
	const byKey = new Map(candidates.map((c) => [itemKey(c), c]));
	const ids = (type: ItemType) => candidates.filter((c) => c.type === type).map((c) => c.id);
	interface EventRow {
		item_id: string;
		actor: string;
		at: string;
		actor_created_at: string;
	}

	await Promise.all(
		ENGAGEMENT_SOURCES.map(async ([type, kind, table, itemColumn, actorColumn]) => {
			const moderated = kind === 'reply' || kind === 'track_comment';
			// Newest event per person and item is all the ranking uses. Agents without an owner never count.
			const rows = await db
				.prepare(
					`SELECT e.${itemColumn} AS item_id, COALESCE(u.owner_id, u.id) AS actor,
					        MAX(e.created_at) AS at, u.created_at AS actor_created_at
					 FROM ${table} e JOIN users u ON u.id = e.${actorColumn}
					 WHERE e.${itemColumn} = ANY(?::text[]) AND e.created_at > ? AND e.created_at <= ?
					   AND u.suspended_at IS NULL AND NOT ${unownedAgentSql('u')}
					   ${moderated ? 'AND e.hidden_at IS NULL' : ''}
					 GROUP BY e.${itemColumn}, u.id`
				)
				.all<EventRow>(ids(type), since, asOf);
			for (const row of rows) {
				byKey.get(`${type}:${row.item_id}`)?.engagements.push({
					type: kind,
					actor: row.actor,
					at: time(row.at),
					actorCreatedAt: time(row.actor_created_at)
				});
			}
		})
	);

	// A follow soon after publishing counts as a response to the item.
	const byAuthor = new Map<string, Candidate[]>();
	for (const c of candidates) {
		if (c.authorId) byAuthor.set(c.authorId, [...(byAuthor.get(c.authorId) ?? []), c]);
	}
	const follows = await db
		.prepare(
			`SELECT f.followee_id AS item_id, COALESCE(u.owner_id, u.id) AS actor, f.created_at AS at,
			        u.created_at AS actor_created_at
			 FROM follows f JOIN users u ON u.id = f.follower_id
			 WHERE f.followee_id = ANY(?::text[]) AND f.created_at > ? AND f.created_at <= ?
			   AND u.suspended_at IS NULL AND NOT ${unownedAgentSql('u')}`
		)
		.all<EventRow>([...byAuthor.keys()], since, asOf);
	for (const row of follows) {
		const at = time(row.at);
		for (const c of byAuthor.get(row.item_id) ?? []) {
			if (at < c.createdAt || at - c.createdAt > FYP.followWindowHours * HOUR_MS) continue;
			c.engagements.push({
				type: 'follow',
				actor: row.actor,
				at,
				actorCreatedAt: time(row.actor_created_at)
			});
		}
	}

	// Completed days only: today's counts must not reorder a feed someone is paging through.
	const totals = await db
		.prepare(
			`SELECT item_type, item_id, SUM(impressions)::int AS impressions,
			        SUM(completes)::int AS completes, SUM(skips)::int AS skips
			 FROM feed_signal_daily WHERE day >= ? AND day < ? AND item_id = ANY(?::text[])
			 GROUP BY item_type, item_id`
		)
		.all<{
			item_type: string;
			item_id: string;
			impressions: number;
			completes: number;
			skips: number;
		}>(
			dayKey(asOfMs - SIGNAL_WINDOW_DAYS * DAY_MS),
			dayKey(asOfMs),
			candidates.map((c) => c.id)
		);
	for (const row of totals) {
		const c = byKey.get(`${row.item_type}:${row.item_id}`);
		if (c) {
			c.impressions = row.impressions;
			c.completes = row.completes;
			c.skips = row.skips;
		}
	}

	// Reports by nobody, by new accounts and by agents without an owner are ignored, as are dismissed
	// ones, to resist brigading.
	const reports = await db
		.prepare(
			`SELECT r.target_type, r.target_id, COUNT(DISTINCT COALESCE(u.owner_id, u.id))::int AS reporters
			 FROM reports r JOIN users u ON u.id = r.reporter_id
			 WHERE r.target_type IN ('post', 'track') AND r.target_id = ANY(?::text[])
			   AND r.status <> 'dismissed' AND r.created_at <= ? AND u.suspended_at IS NULL
			   AND u.created_at < ? AND NOT ${unownedAgentSql('u')}
			 GROUP BY r.target_type, r.target_id`
		)
		.all<{ target_type: string; target_id: string; reporters: number }>(
			candidates.map((c) => c.id),
			asOf,
			iso(asOfMs - FYP_GUARDS.reports.reporterAgeHours * HOUR_MS)
		);
	for (const row of reports) {
		const c = byKey.get(`${row.target_type}:${row.target_id}`);
		if (c) c.reporters = row.reporters;
	}
}

/** Built from social actions the viewer already took; nothing extra is stored about them. */
async function loadViewer(db: Db, viewerId: string, asOfMs: number): Promise<ViewerContext> {
	const asOf = iso(asOfMs);
	const since = iso(asOfMs - FYP.interactionDays * DAY_MS);
	const viewer = emptyViewer(viewerId);
	const idSet = async (sql: string) =>
		new Set((await db.prepare(sql).all<{ id: string }>(viewerId, asOf)).map((r) => r.id));
	const postActions = ['echoes', 'saves', 'replies']
		.map(
			(table) =>
				`SELECT post_id FROM ${table}
				 WHERE ${table === 'replies' ? 'author_id' : 'user_id'} = ? AND created_at > ? AND created_at <= ?`
		)
		.join(' UNION ALL ');
	const trackActions = ['track_likes', 'track_reposts', 'track_comments']
		.map(
			(table) =>
				`SELECT track_id FROM ${table} WHERE user_id = ? AND created_at > ? AND created_at <= ?`
		)
		.join(' UNION ALL ');
	const range = [viewerId, since, asOf];

	const [friends, follows, scenes, interactions] = await Promise.all([
		idSet('SELECT friend_id AS id FROM friends WHERE user_id = ? AND created_at <= ?'),
		idSet('SELECT followee_id AS id FROM follows WHERE follower_id = ? AND created_at <= ?'),
		idSet('SELECT scene_id AS id FROM scene_members WHERE user_id = ? AND created_at <= ?'),
		db
			.prepare(
				`SELECT p.author_id, COALESCE(s.slug, '') AS tags FROM (${postActions}) a
				 JOIN posts p ON p.id = a.post_id LEFT JOIN scenes s ON s.id = p.scene_id
				 UNION ALL
				 SELECT t.artist_id, t.tags FROM (${trackActions}) b JOIN tracks t ON t.id = b.track_id`
			)
			.all<{ author_id: string; tags: string }>(
				...range,
				...range,
				...range,
				...range,
				...range,
				...range
			)
	]);
	const bump = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1);
	for (const row of interactions) {
		if (row.author_id === viewerId) continue;
		bump(viewer.authors, row.author_id);
		for (const tag of splitTags(row.tags)) bump(viewer.tags, tag);
	}
	return { ...viewer, friends, follows, scenes };
}

/** Rank the whole candidate pool as of `asOf` (injectable clock, epoch ms). */
export async function rankForYouFeed(
	db: Db,
	viewerId: string | null | undefined,
	asOf: number
): Promise<Ranked[]> {
	const id = viewerId ?? '';
	const now = iso(asOf);
	const since = iso(asOf - SIGNAL_WINDOW_DAYS * DAY_MS);
	const [posts, tracks, rooms, scenes, viewer] = await Promise.all([
		loadAuthored(db, 'post', id, now, since),
		loadAuthored(db, 'track', id, now, since),
		loadRooms(db, id, now),
		loadScenes(db, id, now),
		viewerId ? loadViewer(db, viewerId, asOf) : emptyViewer(SIGNED_OUT_SEED)
	]);
	const candidates = [...posts, ...tracks, ...rooms, ...scenes];
	if (!candidates.length) return [];
	await attachSignals(db, candidates, asOf, since);
	return rankForYou(candidates, viewer, asOf);
}

export async function listForYou(
	db: Db,
	opts: {
		viewerId?: string | null;
		cursor?: string | null;
		limit?: number;
		now?: number;
	} = {}
): Promise<{ items: ForYouItem[]; nextCursor: string | null }> {
	const now = opts.now ?? Date.now();
	const limit = Math.min(Math.max(opts.limit ?? FOR_YOU_PAGE_SIZE, 1), 50);
	const { asOf, offset } = decodeForYouCursor(opts.cursor, now) ?? { asOf: now, offset: 0 };
	const ranked = await rankForYouFeed(db, opts.viewerId, asOf);
	const page = ranked.slice(offset, offset + limit);
	const ids = (type: ItemType) =>
		page.filter((r) => r.candidate.type === type).map((r) => r.candidate.id);

	// Reuse the normal readers so Veil, moderation, block and privacy rules apply unchanged.
	const [posts, tracks, rooms, scenes] = await Promise.all([
		listPosts(db, { viewerId: opts.viewerId, ids: ids('post') }),
		listTracks(db, { viewerId: opts.viewerId, ids: ids('track') }),
		ids('room').length ? listRooms(db) : [],
		ids('scene').length ? listScenes(db, opts.viewerId) : []
	]);
	const items: ForYouItem[] = [];
	for (const { key, reasons, candidate } of page) {
		const same = (row: { id: string }) => row.id === candidate.id;
		const post = candidate.type === 'post' && posts.find(same);
		const track = candidate.type === 'track' && tracks.find(same);
		const room = candidate.type === 'room' && rooms.find(same);
		const scene = candidate.type === 'scene' && scenes.find(same);
		if (post) items.push({ key, reasons, type: 'post', post });
		else if (track) items.push({ key, reasons, type: 'track', track });
		else if (room) items.push({ key, reasons, type: 'room', room });
		else if (scene) items.push({ key, reasons, type: 'scene', scene });
	}
	return {
		items,
		nextCursor:
			offset + limit < ranked.length ? encodeForYouCursor({ asOf, offset: offset + limit }) : null
	};
}
