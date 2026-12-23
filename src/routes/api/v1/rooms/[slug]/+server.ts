import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiError, apiErrorFrom, resolveActor } from '$lib/server/api';
import { getRoomBySlug, hydratePostView } from '$lib/server/social';
import { notBlockedSql } from '$lib/server/blocks';
import { listCoauthorsByPost } from '$lib/server/provenance';

export const GET: RequestHandler = async (event) => {
	try {
		const db = await getDb();
		const actor = await resolveActor(db, event);
		const room = await getRoomBySlug(db, event.params.slug);
		if (!room) return apiError('Room not found', 404);

		const viewerId = actor?.id ?? '';
		const rawLimit = Number(event.url.searchParams.get('limit') ?? 25);
		const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 100) : 25;

		const params: unknown[] = [viewerId, viewerId, viewerId, viewerId, room.id, viewerId];
		let blockClause = '';
		if (viewerId) {
			blockClause = `AND ${notBlockedSql('post.author_id')}`;
			params.push(viewerId, viewerId);
		}
		params.push(limit);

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
				 WHERE post.room_id = ? AND (post.visibility = 'public' OR post.author_id = ?)
				   AND post.hidden_at IS NULL AND author.suspended_at IS NULL
				   ${blockClause}
				 ORDER BY post.created_at DESC, post.id DESC
				 LIMIT ?`
			)
			.all(...params)) as Record<string, unknown>[];

		const posts = rows.map(hydratePostView);
		const visibleIds = posts.filter((p) => !p.veil_hidden).map((p) => p.id);
		if (visibleIds.length) {
			const coauthorsMap = await listCoauthorsByPost(db, visibleIds);
			for (const p of posts) {
				p.coauthors = p.veil_hidden ? [] : (coauthorsMap[p.id] ?? []);
			}
		}

		return json({ ok: true, room, posts });
	} catch (err) {
		return apiErrorFrom(err);
	}
};
