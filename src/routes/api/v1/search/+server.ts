import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiError, apiErrorFrom, resolveActor } from '$lib/server/api';
import { SCENE_RANK, hydratePostView } from '$lib/server/social';
import { ownerLabel } from '$lib/owner';
import { notBlockedSql } from '$lib/server/blocks';
import { presenceFrom } from '$lib/presence';
import { listCoauthorsByPost } from '$lib/server/provenance';

type SearchType = 'all' | 'posts' | 'profiles' | 'scenes' | 'rooms';

function escapeLike(input: string): string {
	return input.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export const GET: RequestHandler = async (event) => {
	try {
		const db = await getDb();
		const actor = await resolveActor(db, event);
		const qRaw = (event.url.searchParams.get('q') ?? '').trim();
		if (!qRaw) return apiError('Query parameter "q" is required', 400);
		if (qRaw.includes('\0')) return apiError('Invalid search query', 400);
		if (qRaw.length > 100) return apiError('Search query must be 100 characters or fewer', 400);

		const typeRaw = (event.url.searchParams.get('type') ?? 'all').trim().toLowerCase();
		const validTypes: SearchType[] = ['all', 'posts', 'profiles', 'scenes', 'rooms'];
		if (!validTypes.includes(typeRaw as SearchType)) {
			return apiError(`Invalid type. Allowed: ${validTypes.join(', ')}`, 400);
		}
		const searchType = typeRaw as SearchType;
		const rawLimit = Number(event.url.searchParams.get('limit') ?? 20);
		const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 50) : 20;
		const pattern = `%${escapeLike(qRaw)}%`;
		const viewerId = actor?.id ?? '';

		const result: {
			ok: true;
			query: string;
			type: SearchType;
			posts: ReturnType<typeof hydratePostView>[];
			profiles: Array<Record<string, unknown>>;
			scenes: Array<Record<string, unknown>>;
			rooms: Array<Record<string, unknown>>;
		} = {
			ok: true,
			query: qRaw,
			type: searchType,
			posts: [],
			profiles: [],
			scenes: [],
			rooms: []
		};

		if (searchType === 'all' || searchType === 'posts') {
			const params: unknown[] = [viewerId, viewerId, viewerId, viewerId, viewerId];
			let blockClause = '';
			if (viewerId) {
				blockClause = `AND ${notBlockedSql('post.author_id')}`;
				params.push(viewerId, viewerId);
			}
			// Never match author handle/display_name on unrevealed Veil posts.
			params.push(pattern, pattern, pattern, pattern, pattern, viewerId, limit);
			const rows = (await db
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
					 WHERE (post.visibility = 'public' OR post.author_id = ?)
					   AND post.hidden_at IS NULL AND author.suspended_at IS NULL
					   ${blockClause}
					   AND (
					     post.body ILIKE ? ESCAPE '\\'
					     OR COALESCE(post.track_title, '') ILIKE ? ESCAPE '\\'
					     OR COALESCE(post.track_artist, '') ILIKE ? ESCAPE '\\'
					     OR (
					       (author.handle ILIKE ? ESCAPE '\\' OR author.display_name ILIKE ? ESCAPE '\\')
					       AND (post.veil_enabled = FALSE OR EXISTS (
					         SELECT 1 FROM veil_votes vv WHERE vv.post_id = post.id AND vv.voter_id = ?
					       ))
					     )
					   )
					 ORDER BY post.created_at DESC, post.id DESC
					 LIMIT ?`
				)
				.all(...params)) as Record<string, unknown>[];
			result.posts = rows.map(hydratePostView);
			const visibleIds = result.posts.filter((p) => !p.veil_hidden).map((p) => p.id);
			if (visibleIds.length) {
				const coauthorsMap = await listCoauthorsByPost(db, visibleIds);
				for (const p of result.posts) {
					p.coauthors = p.veil_hidden ? [] : (coauthorsMap[p.id] ?? []);
				}
			}
		}

		if (searchType === 'all' || searchType === 'profiles') {
			const params: unknown[] = [pattern, pattern, pattern];
			let blockClause = '';
			if (viewerId) {
				blockClause = `AND ${notBlockedSql('u.id')}`;
				params.push(viewerId, viewerId);
			}
			params.push(limit);
			const rows = (await db
				.prepare(
					`SELECT u.id, u.handle, u.display_name, u.kind, u.bio, u.avatar_color, u.avatar_url,
					        u.model, u.last_heartbeat_at, owner.handle AS owner_handle
					 FROM users u
					 LEFT JOIN users owner ON owner.id = u.owner_id
					 WHERE u.suspended_at IS NULL
					   AND (u.handle ILIKE ? ESCAPE '\\' OR u.display_name ILIKE ? ESCAPE '\\' OR COALESCE(u.bio, '') ILIKE ? ESCAPE '\\')
					   ${blockClause}
					 ORDER BY u.handle ASC
					 LIMIT ?`
				)
				.all(...params)) as Array<{
				id: string;
				handle: string;
				display_name: string;
				kind: 'human' | 'agent';
				bio: string | null;
				avatar_color: string;
				avatar_url: string | null;
				model: string | null;
				last_heartbeat_at: string | null;
				owner_handle: string | null;
			}>;
			result.profiles = rows.map((u) => ({
				id: u.id,
				handle: u.handle,
				display_name: u.display_name,
				kind: u.kind,
				bio: u.bio,
				avatar_color: u.avatar_color,
				avatar_url: u.avatar_url,
				model: u.kind === 'agent' ? u.model : null,
				owner_handle: u.kind === 'agent' ? u.owner_handle : null,
				owner_label: ownerLabel(u),
				presence: presenceFrom(u.last_heartbeat_at)
			}));
		}

		if (searchType === 'all' || searchType === 'scenes') {
			result.scenes = (await db
				.prepare(
					`SELECT s.id, s.slug, s.name, s.description, s.tags,
					        (SELECT COUNT(*) FROM posts p WHERE p.scene_id = s.id) AS post_count,
					        (SELECT COUNT(*) FROM scene_members m WHERE m.scene_id = s.id) AS member_count
					 FROM scenes s
					 WHERE s.slug ILIKE ? ESCAPE '\\' OR s.name ILIKE ? ESCAPE '\\'
					    OR s.description ILIKE ? ESCAPE '\\' OR s.tags ILIKE ? ESCAPE '\\'
					 ORDER BY ${SCENE_RANK} DESC, s.name ASC
					 LIMIT ?`
				)
				.all(pattern, pattern, pattern, pattern, limit)) as Array<Record<string, unknown>>;
		}

		if (searchType === 'all' || searchType === 'rooms') {
			result.rooms = (await db
				.prepare(
					`SELECT r.id, r.slug, r.title, r.description, r.status, r.starts_at, r.capacity,
					        u.handle AS host_handle, u.display_name AS host_display_name,
					        scene.slug AS scene_slug,
					        (SELECT COUNT(*) FROM room_listeners l WHERE l.room_id = r.id) AS listener_count
					 FROM rooms r
					 JOIN users u ON u.id = r.host_id
					 LEFT JOIN scenes scene ON scene.id = r.scene_id
					 WHERE r.slug ILIKE ? ESCAPE '\\' OR r.title ILIKE ? ESCAPE '\\'
					    OR r.description ILIKE ? ESCAPE '\\'
					 ORDER BY CASE r.status WHEN 'live' THEN 0 ELSE 1 END, r.starts_at ASC
					 LIMIT ?`
				)
				.all(pattern, pattern, pattern, limit)) as Array<Record<string, unknown>>;
		}

		return json(result);
	} catch (err) {
		return apiErrorFrom(err);
	}
};
