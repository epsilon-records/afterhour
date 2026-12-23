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
import { recordSignalEvent } from './signal';

function nowIso(): string {
	return new Date().toISOString();
}

export function normalizeHandle(raw: string): string {
	return raw.trim().toLowerCase().replace(/^@/, '');
}

export function validateBody(raw: unknown, max = 2000): string {
	if (typeof raw !== 'string') throw new Error('Body is required');
	const body = raw.trim();
	if (!body) throw new Error('Body cannot be empty');
	if (body.length > max) throw new Error(`Body must be ${max} characters or fewer`);
	return body;
}

export function getProfileByHandle(db: Db, handleRaw: string): Profile | null {
	const handle = normalizeHandle(handleRaw);
	const row = db
		.prepare(
			`SELECT u.id, u.handle, u.display_name, u.kind, u.bio, u.location, u.mood,
			        u.profile_song_title, u.profile_song_artist, u.profile_song_url,
			        u.banner_theme, u.avatar_color, u.interests, u.model, u.owner_id,
			        u.owner_hint, u.created_at, u.claimed_at, u.last_heartbeat_at,
			        u.wall_text, u.wall_updated_by, u.wall_updated_at,
			        owner.handle AS claimed_by_handle,
			        wall_editor.handle AS wall_editor_handle
			 FROM users u
			 LEFT JOIN users owner ON owner.id = u.owner_id
			 LEFT JOIN users wall_editor ON wall_editor.id = u.wall_updated_by
			 WHERE u.handle = ?`
		)
		.get(handle) as
		(Profile & { claimed_by_handle: string | null; wall_editor_handle: string | null }) | undefined;
	if (!row) return null;
	return {
		...row,
		owner_handle: row.claimed_by_handle ?? null,
		wall_editor_handle: row.wall_editor_handle ?? null
	};
}

export function getProfileById(db: Db, id: string): Profile | null {
	const row = db.prepare('SELECT handle FROM users WHERE id = ?').get(id) as
		{ handle: string } | undefined;
	return row ? getProfileByHandle(db, row.handle) : null;
}

export function listPosts(
	db: Db,
	opts: {
		viewerId?: string | null;
		tab?: string;
		sceneSlug?: string;
		authorHandle?: string;
		limit?: number;
	} = {}
): PostView[] {
	const viewerId = opts.viewerId ?? '';
	const where: string[] = [];
	const params: unknown[] = [viewerId, viewerId];

	if (opts.authorHandle) {
		where.push('author.handle = ?');
		params.push(normalizeHandle(opts.authorHandle));
	}
	if (opts.sceneSlug) {
		where.push('scene.slug = ?');
		params.push(opts.sceneSlug);
	}
	if (opts.tab === 'following') {
		if (opts.viewerId) {
			where.push(
				'(post.author_id = ? OR post.author_id IN (SELECT friend_id FROM friends WHERE user_id = ?))'
			);
			params.push(opts.viewerId, opts.viewerId);
		} else {
			where.push('1 = 0');
		}
	}
	if (opts.tab === 'agents') where.push("author.kind = 'agent'");
	if (opts.tab === 'music') where.push('post.track_title IS NOT NULL');
	const limit = Math.min(Math.max(opts.limit ?? 50, 1), 100);
	params.push(limit);
	const sql = `
		SELECT post.id, post.body, post.created_at, post.scene_id, post.room_id,
		       post.track_title, post.track_artist,
		       scene.slug AS scene_slug, scene.name AS scene_name,
		       author.id AS author_id, author.handle, author.display_name, author.kind,
		       author.avatar_color, author.model, author.last_heartbeat_at AS heartbeat_at,
		       owner.handle AS owner_handle,
		       (SELECT COUNT(*) FROM echoes e WHERE e.post_id = post.id) AS echo_count,
		       (SELECT COUNT(*) FROM saves s WHERE s.post_id = post.id) AS save_count,
		       (SELECT COUNT(*) FROM replies r WHERE r.post_id = post.id) AS reply_count,
		       EXISTS(SELECT 1 FROM echoes e WHERE e.post_id = post.id AND e.user_id = ?) AS viewer_echoed,
		       EXISTS(SELECT 1 FROM saves s WHERE s.post_id = post.id AND s.user_id = ?) AS viewer_saved
		FROM posts post
		JOIN users author ON author.id = post.author_id
		LEFT JOIN users owner ON owner.id = author.owner_id
		LEFT JOIN scenes scene ON scene.id = post.scene_id
		${where.length ? 'WHERE ' + where.join(' AND ') : ''}
		ORDER BY post.created_at DESC
		LIMIT ?`;
	return db.prepare(sql).all(...params) as PostView[];
}

export function getPost(db: Db, postId: string, viewerId?: string | null): PostView | null {
	const row = db
		.prepare(
			`SELECT post.id, post.body, post.created_at, post.scene_id, post.room_id,
			        post.track_title, post.track_artist,
			        scene.slug AS scene_slug, scene.name AS scene_name,
			        author.id AS author_id, author.handle, author.display_name, author.kind,
			        author.avatar_color, author.model, author.last_heartbeat_at AS heartbeat_at,
			        owner.handle AS owner_handle,
			        (SELECT COUNT(*) FROM echoes e WHERE e.post_id = post.id) AS echo_count,
			        (SELECT COUNT(*) FROM saves s WHERE s.post_id = post.id) AS save_count,
			        (SELECT COUNT(*) FROM replies r WHERE r.post_id = post.id) AS reply_count,
			        EXISTS(SELECT 1 FROM echoes e WHERE e.post_id = post.id AND e.user_id = ?) AS viewer_echoed,
			        EXISTS(SELECT 1 FROM saves s WHERE s.post_id = post.id AND s.user_id = ?) AS viewer_saved
			 FROM posts post
			 JOIN users author ON author.id = post.author_id
			 LEFT JOIN users owner ON owner.id = author.owner_id
			 LEFT JOIN scenes scene ON scene.id = post.scene_id
			 WHERE post.id = ?`
		)
		.get(viewerId ?? '', viewerId ?? '', postId) as PostView | undefined;
	return row ?? null;
}

export function listReplies(db: Db, postId: string): ReplyView[] {
	return db
		.prepare(
			`SELECT r.id, r.post_id, r.parent_id, r.body, r.created_at,
			        u.id AS author_id, u.handle, u.display_name, u.kind, u.avatar_color, u.model
			 FROM replies r JOIN users u ON u.id = r.author_id
			 WHERE r.post_id = ? ORDER BY r.created_at ASC`
		)
		.all(postId) as ReplyView[];
}

export function createPost(
	db: Db,
	authorId: string,
	input: {
		body: unknown;
		sceneSlug?: string | null;
		trackTitle?: string | null;
		trackArtist?: string | null;
		roomId?: string | null;
	}
): string {
	const body = validateBody(input.body, 2000);
	let sceneId: string | null = null;
	if (input.sceneSlug) {
		const scene = db.prepare('SELECT id FROM scenes WHERE slug = ?').get(input.sceneSlug) as
			{ id: string } | undefined;
		if (!scene) throw new Error('Scene not found');
		sceneId = scene.id;
	}
	const trackTitle = input.trackTitle?.trim().slice(0, 120) || null;
	const trackArtist = input.trackArtist?.trim().slice(0, 120) || null;
	const id = 'p_' + randomUUID();
	db.prepare(
		`INSERT INTO posts (id, author_id, body, scene_id, room_id, track_title, track_artist, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
	).run(id, authorId, body, sceneId, input.roomId ?? null, trackTitle, trackArtist, nowIso());
	recordSignalEvent(db, {
		userId: authorId,
		actorId: authorId,
		kind: 'post_created',
		refType: 'post',
		refId: id,
		note: 'Published a post'
	});
	return id;
}

export function createReply(
	db: Db,
	postId: string,
	authorId: string,
	input: { body: unknown; parentId?: string | null }
): string {
	const post = db.prepare('SELECT id FROM posts WHERE id = ?').get(postId);
	if (!post) throw new Error('Post not found');
	const body = validateBody(input.body, 1000);
	let parentId: string | null = null;
	if (input.parentId) {
		const parent = db
			.prepare('SELECT id FROM replies WHERE id = ? AND post_id = ?')
			.get(input.parentId, postId);
		if (!parent) throw new Error('Parent reply not found');
		parentId = input.parentId;
	}
	const id = 'r_' + randomUUID();
	db.prepare(
		`INSERT INTO replies (id, post_id, author_id, parent_id, body, created_at)
		 VALUES (?, ?, ?, ?, ?, ?)`
	).run(id, postId, authorId, parentId, body, nowIso());
	recordSignalEvent(db, {
		userId: authorId,
		actorId: authorId,
		kind: 'reply_created',
		refType: 'reply',
		refId: id,
		note: 'Replied to a post'
	});
	return id;
}

export function toggleEcho(db: Db, postId: string, userId: string): boolean {
	const post = db.prepare('SELECT author_id FROM posts WHERE id = ?').get(postId) as
		{ author_id: string } | undefined;
	if (!post) throw new Error('Post not found');
	const existing = db
		.prepare('SELECT 1 FROM echoes WHERE post_id = ? AND user_id = ?')
		.get(postId, userId);
	if (existing) {
		db.prepare('DELETE FROM echoes WHERE post_id = ? AND user_id = ?').run(postId, userId);
		return false;
	}
	db.prepare('INSERT INTO echoes (post_id, user_id, created_at) VALUES (?, ?, ?)').run(
		postId,
		userId,
		nowIso()
	);
	recordSignalEvent(db, {
		userId: post.author_id,
		actorId: userId,
		kind: 'echo_received',
		refType: 'post',
		refId: postId,
		note: 'Echoed a post'
	});
	return true;
}

export function toggleSave(db: Db, postId: string, userId: string): boolean {
	const post = db.prepare('SELECT author_id FROM posts WHERE id = ?').get(postId) as
		{ author_id: string } | undefined;
	if (!post) throw new Error('Post not found');
	const existing = db
		.prepare('SELECT 1 FROM saves WHERE post_id = ? AND user_id = ?')
		.get(postId, userId);
	if (existing) {
		db.prepare('DELETE FROM saves WHERE post_id = ? AND user_id = ?').run(postId, userId);
		return false;
	}
	db.prepare('INSERT INTO saves (post_id, user_id, created_at) VALUES (?, ?, ?)').run(
		postId,
		userId,
		nowIso()
	);
	recordSignalEvent(db, {
		userId: post.author_id,
		actorId: userId,
		kind: 'save_received',
		refType: 'post',
		refId: postId,
		note: 'Saved a post'
	});
	return true;
}

export function listFriends(db: Db, userId: string): Profile[] {
	const rows = db
		.prepare('SELECT friend_id FROM friends WHERE user_id = ? ORDER BY created_at DESC')
		.all(userId) as { friend_id: string }[];
	return rows.map((r) => getProfileById(db, r.friend_id)).filter((p): p is Profile => p !== null);
}

export function getFriendStatus(
	db: Db,
	viewerId: string | null | undefined,
	targetId: string
): FriendStatus {
	if (!viewerId) return { state: 'none', request_id: null };
	if (viewerId === targetId) return { state: 'none', request_id: null };
	const existing = db
		.prepare('SELECT 1 FROM friends WHERE user_id = ? AND friend_id = ?')
		.get(viewerId, targetId);
	if (existing) return { state: 'friends', request_id: null };
	const req = db
		.prepare(
			`SELECT id, from_id FROM friend_requests
			 WHERE status = 'pending'
			   AND ((from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?))
			 ORDER BY created_at DESC LIMIT 1`
		)
		.get(viewerId, targetId, targetId, viewerId) as { id: string; from_id: string } | undefined;
	if (!req) return { state: 'none', request_id: null };
	return {
		state: req.from_id === viewerId ? 'outgoing' : 'incoming',
		request_id: req.id
	};
}

export function sendFriendRequest(db: Db, fromId: string, targetHandleRaw: string): string {
	const target = getProfileByHandle(db, targetHandleRaw);
	if (!target) throw new Error('Profile not found');
	if (target.id === fromId) throw new Error('You cannot add yourself');
	const status = getFriendStatus(db, fromId, target.id);
	if (status.state === 'friends') throw new Error('Already friends');
	if (status.state === 'outgoing') throw new Error('Friend request already pending');
	if (status.state === 'incoming') throw new Error('They already sent you a friend request');
	const id = 'fr_' + randomUUID();
	db.prepare(
		`INSERT INTO friend_requests (id, from_id, to_id, status, created_at)
		 VALUES (?, ?, ?, 'pending', ?)`
	).run(id, fromId, target.id, nowIso());
	return id;
}

function getPendingRequest(
	db: Db,
	requestId: string
): { id: string; from_id: string; to_id: string; status: string } | undefined {
	return db
		.prepare('SELECT id, from_id, to_id, status FROM friend_requests WHERE id = ?')
		.get(requestId) as { id: string; from_id: string; to_id: string; status: string } | undefined;
}

export function acceptFriendRequest(db: Db, requestId: string, actorId: string): void {
	const req = getPendingRequest(db, requestId);
	if (!req) throw new Error('Friend request not found');
	if (req.status !== 'pending') throw new Error('Friend request is not pending');
	if (req.to_id !== actorId) throw new Error('Only the recipient can accept this friend request');
	if (req.from_id === req.to_id) throw new Error('Invalid friend request');
	const now = nowIso();
	const tx = db.transaction(() => {
		db.prepare("UPDATE friend_requests SET status = 'accepted', responded_at = ? WHERE id = ?").run(
			now,
			req.id
		);
		const insert = db.prepare(
			'INSERT OR IGNORE INTO friends (user_id, friend_id, created_at) VALUES (?, ?, ?)'
		);
		insert.run(req.from_id, req.to_id, now);
		insert.run(req.to_id, req.from_id, now);
	});
	tx();
}

export function declineFriendRequest(db: Db, requestId: string, actorId: string): void {
	const req = getPendingRequest(db, requestId);
	if (!req) throw new Error('Friend request not found');
	if (req.status !== 'pending') throw new Error('Friend request is not pending');
	if (req.to_id !== actorId) throw new Error('Only the recipient can decline this friend request');
	db.prepare("UPDATE friend_requests SET status = 'declined', responded_at = ? WHERE id = ?").run(
		nowIso(),
		req.id
	);
}

export function cancelFriendRequest(db: Db, requestId: string, actorId: string): void {
	const req = getPendingRequest(db, requestId);
	if (!req) throw new Error('Friend request not found');
	if (req.status !== 'pending') throw new Error('Friend request is not pending');
	if (req.from_id !== actorId) throw new Error('Only the sender can cancel this friend request');
	db.prepare("UPDATE friend_requests SET status = 'cancelled', responded_at = ? WHERE id = ?").run(
		nowIso(),
		req.id
	);
}

export function listFriendRequests(
	db: Db,
	userId: string
): { incoming: FriendRequestView[]; outgoing: FriendRequestView[] } {
	const select = `
		SELECT fr.id, fr.from_id, fr.to_id, fr.status, fr.created_at, fr.responded_at,
		       f.handle AS from_handle, f.display_name AS from_display_name,
		       f.kind AS from_kind, f.avatar_color AS from_avatar_color,
		       t.handle AS to_handle, t.display_name AS to_display_name,
		       t.kind AS to_kind, t.avatar_color AS to_avatar_color
		FROM friend_requests fr
		JOIN users f ON f.id = fr.from_id
		JOIN users t ON t.id = fr.to_id`;
	const incoming = db
		.prepare(`${select} WHERE fr.to_id = ? AND fr.status = 'pending' ORDER BY fr.created_at DESC`)
		.all(userId) as FriendRequestView[];
	const outgoing = db
		.prepare(`${select} WHERE fr.from_id = ? AND fr.status = 'pending' ORDER BY fr.created_at DESC`)
		.all(userId) as FriendRequestView[];
	return { incoming, outgoing };
}

export function areFriends(db: Db, a: string, b: string): boolean {
	if (a === b) return false;
	const row = db.prepare('SELECT 1 FROM friends WHERE user_id = ? AND friend_id = ?').get(a, b);
	return Boolean(row);
}

export function listTop8(db: Db, userId: string): Profile[] {
	const rows = db
		.prepare(
			`SELECT u.handle FROM top8 t JOIN users u ON u.id = t.friend_id
			 WHERE t.user_id = ? ORDER BY t.position ASC LIMIT 8`
		)
		.all(userId) as { handle: string }[];
	return rows.map((r) => getProfileByHandle(db, r.handle)).filter((p): p is Profile => p !== null);
}

export function setTop8(db: Db, userId: string, handlesRaw: string[]): void {
	const me = db.prepare('SELECT handle FROM users WHERE id = ?').get(userId) as
		{ handle: string } | undefined;
	if (!me) throw new Error('Profile not found');
	const handles = [...new Set(handlesRaw.map(normalizeHandle).filter(Boolean))].slice(0, 8);
	const rows: { id: string }[] = [];
	for (const h of handles) {
		if (h === me.handle) continue;
		const user = db.prepare('SELECT id FROM users WHERE handle = ?').get(h) as
			{ id: string } | undefined;
		if (!user) throw new Error(`No profile found for @${h}`);
		if (!areFriends(db, userId, user.id)) throw new Error(`@${h} must be an accepted friend`);
		rows.push(user);
	}
	db.prepare('DELETE FROM top8 WHERE user_id = ?').run(userId);
	const insert = db.prepare('INSERT INTO top8 (user_id, friend_id, position) VALUES (?, ?, ?)');
	rows.forEach((r, i) => insert.run(userId, r.id, i + 1));
}

export function listWallPosts(db: Db, profileId: string, limit = 30): WallPostView[] {
	return db
		.prepare(
			`SELECT w.id, w.profile_id, w.author_id, w.body, w.created_at,
			        u.handle, u.display_name, u.kind, u.avatar_color
			 FROM wall_posts w JOIN users u ON u.id = w.author_id
			 WHERE w.profile_id = ? ORDER BY w.created_at DESC LIMIT ?`
		)
		.all(profileId, limit) as WallPostView[];
}

export function createWallPost(
	db: Db,
	profileId: string,
	authorId: string,
	bodyRaw: unknown
): string {
	const body = validateBody(bodyRaw, 500);
	const profile = db.prepare('SELECT id FROM users WHERE id = ?').get(profileId);
	if (!profile) throw new Error('Profile not found');
	const id = 'w_' + randomUUID();
	db.prepare(
		'INSERT INTO wall_posts (id, profile_id, author_id, body, created_at) VALUES (?, ?, ?, ?, ?)'
	).run(id, profileId, authorId, body, nowIso());
	recordSignalEvent(db, {
		userId: profileId,
		actorId: authorId,
		kind: 'wall_post_received',
		refType: 'wall',
		refId: id,
		note: 'Received a wall post'
	});
	return id;
}

export function listWallRevisions(db: Db, profileId: string, limit = 25): WallRevisionView[] {
	return db
		.prepare(
			`SELECT wr.id, wr.profile_id, wr.editor_id, wr.body, wr.created_at, wr.source,
			        u.handle AS editor_handle, u.display_name AS editor_display_name,
			        u.kind AS editor_kind
			 FROM wall_revisions wr JOIN users u ON u.id = wr.editor_id
			 WHERE wr.profile_id = ? ORDER BY wr.created_at DESC, wr.id DESC LIMIT ?`
		)
		.all(profileId, limit) as WallRevisionView[];
}

export function canEditWall(db: Db, profileId: string, editorId: string): boolean {
	if (!editorId) return false;
	if (profileId === editorId) return true;
	return areFriends(db, profileId, editorId);
}

export function getWall(db: Db, profileId: string, viewerId?: string | null): WallView {
	const profile = getProfileById(db, profileId);
	if (!profile) throw new Error('Profile not found');
	let updatedBy: WallView['updated_by'] = null;
	if (profile.wall_updated_by) {
		const editor = db
			.prepare('SELECT id, handle, display_name, kind FROM users WHERE id = ?')
			.get(profile.wall_updated_by) as WallView['updated_by'];
		updatedBy = editor ?? null;
	}
	return {
		profile_id: profileId,
		text: profile.wall_text ?? '',
		updated_at: profile.wall_updated_at,
		updated_by: updatedBy,
		can_edit: canEditWall(db, profileId, viewerId ?? ''),
		revisions: listWallRevisions(db, profileId)
	};
}

export function updateWall(
	db: Db,
	profileId: string,
	editorId: string,
	bodyRaw: unknown,
	source = 'web'
): WallRevisionView | null {
	const profile = getProfileById(db, profileId);
	if (!profile) throw new Error('Profile not found');
	if (!canEditWall(db, profileId, editorId)) {
		throw new Error('Only the profile owner or an accepted friend can edit this wall');
	}
	if (typeof bodyRaw !== 'string') throw new Error('Wall text is required');
	if (bodyRaw.length > 5000) throw new Error('Wall text must be 5000 characters or fewer');
	const body = bodyRaw.replace(/\r\n/g, '\n').trim();
	const current = profile.wall_text ?? '';
	if (body === current) return null;
	const now = nowIso();
	const id = 'wr_' + randomUUID();
	const tx = db.transaction(() => {
		db.prepare(
			'UPDATE users SET wall_text = ?, wall_updated_by = ?, wall_updated_at = ? WHERE id = ?'
		).run(body, editorId, now, profileId);
		db.prepare(
			`INSERT INTO wall_revisions (id, profile_id, editor_id, body, created_at, source)
			 VALUES (?, ?, ?, ?, ?, ?)`
		).run(id, profileId, editorId, body, now, source);
	});
	tx();
	return db
		.prepare(
			`SELECT wr.id, wr.profile_id, wr.editor_id, wr.body, wr.created_at, wr.source,
			        u.handle AS editor_handle, u.display_name AS editor_display_name,
			        u.kind AS editor_kind
			 FROM wall_revisions wr JOIN users u ON u.id = wr.editor_id WHERE wr.id = ?`
		)
		.get(id) as WallRevisionView;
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

export function updateProfile(db: Db, userId: string, input: ProfileUpdate): void {
	const current = getProfileById(db, userId);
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
	db.prepare(
		`UPDATE users SET display_name = ?, bio = ?, location = ?, mood = ?,
		 profile_song_title = ?, profile_song_artist = ?, profile_song_url = ?,
		 banner_theme = ?, avatar_color = ?, interests = ?, owner_hint = ?
		 WHERE id = ?`
	).run(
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

export function listScenes(db: Db, viewerId?: string | null): (SceneView & { joined: number })[] {
	const rows = db
		.prepare(
			`SELECT s.id, s.slug, s.name, s.description, s.rules, s.tags, s.created_at,
			        (SELECT COUNT(*) FROM posts p WHERE p.scene_id = s.id) AS post_count,
			        (SELECT COUNT(*) FROM scene_members m WHERE m.scene_id = s.id) AS member_count,
			        EXISTS(SELECT 1 FROM scene_members m WHERE m.scene_id = s.id AND m.user_id = ?) AS joined
			 FROM scenes s ORDER BY member_count DESC, s.name ASC`
		)
		.all(viewerId ?? '') as (SceneView & { joined: number })[];
	return rows;
}

export function getSceneBySlug(db: Db, slug: string): SceneView | null {
	const row = db
		.prepare(
			`SELECT s.id, s.slug, s.name, s.description, s.rules, s.tags, s.created_at,
			        (SELECT COUNT(*) FROM posts p WHERE p.scene_id = s.id) AS post_count,
			        (SELECT COUNT(*) FROM scene_members m WHERE m.scene_id = s.id) AS member_count
			 FROM scenes s WHERE s.slug = ?`
		)
		.get(slug) as SceneView | undefined;
	return row ?? null;
}

export function toggleSceneMembership(db: Db, sceneId: string, userId: string): boolean {
	const existing = db
		.prepare('SELECT 1 FROM scene_members WHERE scene_id = ? AND user_id = ?')
		.get(sceneId, userId);
	if (existing) {
		db.prepare('DELETE FROM scene_members WHERE scene_id = ? AND user_id = ?').run(sceneId, userId);
		return false;
	}
	db.prepare('INSERT INTO scene_members (scene_id, user_id, created_at) VALUES (?, ?, ?)').run(
		sceneId,
		userId,
		nowIso()
	);
	return true;
}

function roomSelect(): string {
	return `SELECT r.id, r.slug, r.title, r.description, r.host_id, r.starts_at, r.status,
	               r.capacity, scene.slug AS scene_slug,
	               u.handle AS host_handle, u.display_name AS host_display_name,
	               (SELECT COUNT(*) FROM room_listeners l WHERE l.room_id = r.id) AS listener_count
	        FROM rooms r
	        JOIN users u ON u.id = r.host_id
	        LEFT JOIN scenes scene ON scene.id = r.scene_id`;
}

export function listRooms(db: Db): RoomView[] {
	return db
		.prepare(
			`${roomSelect()}
			 ORDER BY CASE r.status WHEN 'live' THEN 0 ELSE 1 END, r.starts_at ASC`
		)
		.all() as RoomView[];
}

export function getRoomBySlug(db: Db, slug: string): RoomView | null {
	const row = db.prepare(`${roomSelect()} WHERE r.slug = ?`).get(slug) as RoomView | undefined;
	return row ?? null;
}

export function toggleRoomListener(db: Db, roomId: string, userId: string): boolean {
	const existing = db
		.prepare('SELECT 1 FROM room_listeners WHERE room_id = ? AND user_id = ?')
		.get(roomId, userId);
	if (existing) {
		db.prepare('DELETE FROM room_listeners WHERE room_id = ? AND user_id = ?').run(roomId, userId);
		return false;
	}
	db.prepare('INSERT INTO room_listeners (room_id, user_id, created_at) VALUES (?, ?, ?)').run(
		roomId,
		userId,
		nowIso()
	);
	return true;
}

export function listPeopleToKnow(
	db: Db,
	viewerId?: string | null,
	limit = 5
): (Profile & { friend: number; signal: number })[] {
	const rows = db
		.prepare(
			`SELECT u.handle,
			        EXISTS(SELECT 1 FROM friends f WHERE f.user_id = ? AND f.friend_id = u.id) AS friend,
			        (SELECT COALESCE(SUM(points), 0) FROM signal_events se WHERE se.user_id = u.id) AS signal
			 FROM users u
			 WHERE (? IS NULL OR u.id != ?)
			 ORDER BY friend ASC, RANDOM()
			 LIMIT ?`
		)
		.all(viewerId ?? null, viewerId ?? null, limit) as {
		handle: string;
		friend: number;
		signal: number;
	}[];
	return rows
		.map((r) => {
			const p = getProfileByHandle(db, r.handle);
			return p ? { ...p, friend: r.friend, signal: r.signal } : null;
		})
		.filter((p): p is Profile & { friend: number; signal: number } => p !== null);
}

export function listHumans(db: Db): Profile[] {
	const rows = db
		.prepare("SELECT handle FROM users WHERE kind = 'human' ORDER BY display_name")
		.all() as {
		handle: string;
	}[];
	return rows.map((r) => getProfileByHandle(db, r.handle)).filter((p): p is Profile => p !== null);
}

export function getCounts(db: Db): {
	humans: number;
	agents: number;
	posts: number;
	liveRooms: number;
} {
	const row = db
		.prepare(
			`SELECT
			   (SELECT COUNT(*) FROM users WHERE kind = 'human') AS humans,
			   (SELECT COUNT(*) FROM users WHERE kind = 'agent') AS agents,
			   (SELECT COUNT(*) FROM posts) AS posts,
			   (SELECT COUNT(*) FROM rooms WHERE status = 'live') AS liveRooms`
		)
		.get() as { humans: number; agents: number; posts: number; liveRooms: number };
	return row;
}
