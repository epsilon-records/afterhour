import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Db } from './db';
import { StatusError } from './errors';
import type { Actor, ResolvedSettings } from './settings';
import { getSettings, listSettingChanges, updateSetting } from './settings';
import { recordAdminAction, listAdminActions } from './audit';
import { normalizeHandle } from './handles';
import { refreshIdentityLink } from './identity';
import { deleteStoredObject } from './storage';
import { RATE_LIMITS, rateLimitStats, trackedKeys, type RateLimitAction } from './rateLimit';
import { REPORT_TARGET_TYPES, type ReportTargetType } from '$lib/reports';

/**
 * Back office for the /admin panel. The panel is gated on the signed-in person holding an
 * EpsilonKit ID that appears in AFTERHOUR_ADMINS, and everything it can do here is also
 * available (behind the operator bearer token) through /api/admin — both paths write to the
 * same audit log, so there is one moderation implementation, not two.
 */

/* --------------------------------- Gate --------------------------------- */

/** Ship flag: the panel and its API answer 404 until AFTERHOUR_ADMIN_PANEL=true. */
export function adminPanelEnabled(): boolean {
	return process.env.AFTERHOUR_ADMIN_PANEL?.trim().toLowerCase() === 'true';
}

/** EpsilonKit IDs (the sign-in subject stored in users.clerk_user_id) allowed into /admin. */
export function adminSubjects(): Set<string> {
	return new Set(
		(process.env.AFTERHOUR_ADMINS ?? '')
			.split(',')
			.map((entry) => entry.trim().toLowerCase())
			.filter(Boolean)
	);
}

export interface AdminIdentity {
	userId: string;
	handle: string;
	label: string;
	epsilonKitId: string | null;
}

export async function sessionActor(
	db: Db,
	user: { id: string } | null
): Promise<AdminIdentity | null> {
	if (!user) return null;
	const row = await db
		.prepare('SELECT id, handle, kind, clerk_user_id FROM users WHERE id = ?')
		.get<{ id: string; handle: string; kind: string; clerk_user_id: string | null }>(user.id);
	if (!row || row.kind !== 'human') return null;
	// An EpsilonKit ID listed in AFTERHOUR_ADMINS is the key. Handle matches only support
	// local development accounts that have never completed an EpsilonKit ID sign-in.
	const subjects = adminSubjects();
	if (!subjects.size) return null;
	if (row.clerk_user_id && subjects.has(row.clerk_user_id.toLowerCase())) {
		return {
			userId: row.id,
			handle: row.handle,
			label: `admin:${row.handle}`,
			epsilonKitId: row.clerk_user_id
		};
	}
	if (!row.clerk_user_id && subjects.has(`@${row.handle.toLowerCase()}`)) {
		return { userId: row.id, handle: row.handle, label: `admin:${row.handle}`, epsilonKitId: null };
	}
	return null;
}

/** Throws 401 when nobody is signed in and 403 when the account is not an EpsilonKit ID admin. */
export async function requirePanelAdmin(
	db: Db,
	user: { id: string } | null
): Promise<AdminIdentity> {
	if (!user) throw new StatusError('Sign in with an admin EpsilonKit ID account', 401);
	const identity = await sessionActor(db, user);
	if (!identity) throw new StatusError('This EpsilonKit ID is not an Afterhour admin', 403);
	return identity;
}

export function panelActor(identity: AdminIdentity): Actor {
	return { kind: 'session', userId: identity.userId, label: identity.label };
}

/* ------------------------------ Token rotation ------------------------------ */

export const ADMIN_TOKEN_PREFIX = 'ahadm';

export interface AdminTokenRow {
	id: string;
	label: string;
	created_by: string;
	created_at: string;
	revoked_at: string | null;
	last_used_at: string | null;
}

/** Mint a new operator token. The plaintext is returned once; only its hash is stored. */
export async function rotateAdminToken(
	db: Db,
	actor: Actor,
	label?: string
): Promise<{ token: string; row: AdminTokenRow }> {
	const raw = `${ADMIN_TOKEN_PREFIX}_${randomBytes(32).toString('base64url')}`;
	const id = 'at_' + randomUUID();
	const now = new Date().toISOString();
	const cleanLabel = (label ?? '').trim().slice(0, 60) || `rotated ${now.slice(0, 10)}`;
	await db.transaction(async (tx) => {
		await tx
			.prepare(
				`INSERT INTO admin_tokens (id, label, token_hash, created_by, created_at)
				 VALUES (?, ?, ?, ?, ?)`
			)
			.run(id, cleanLabel, createHash('sha256').update(raw).digest('hex'), actor.label, now);
		await recordAdminAction(
			tx,
			actor,
			'token.rotate',
			{ type: 'admin_token', id },
			'Rotated the operator admin token from the admin panel',
			{ label: cleanLabel }
		);
	});
	const row = (await db
		.prepare(
			'SELECT id, label, created_by, created_at, revoked_at, last_used_at FROM admin_tokens WHERE id = ?'
		)
		.get<AdminTokenRow>(id))!;
	return { token: raw, row };
}

export async function listAdminTokens(
	db: Db
): Promise<(AdminTokenRow & { env_active: boolean })[]> {
	const rows = await db
		.prepare(
			'SELECT id, label, created_by, created_at, revoked_at, last_used_at FROM admin_tokens ORDER BY created_at DESC'
		)
		.all<AdminTokenRow>();
	const envActive = Boolean(process.env.AFTERHOUR_ADMIN_TOKEN?.trim());
	return rows.map((row) => ({ ...row, env_active: envActive }));
}

export async function revokeAdminToken(db: Db, id: string, actor: Actor): Promise<void> {
	const row = await db
		.prepare('SELECT id, label FROM admin_tokens WHERE id = ?')
		.get<{ id: string; label: string }>(id);
	if (!row) throw new StatusError('Token not found', 404);
	await db.transaction(async (tx) => {
		await tx
			.prepare('UPDATE admin_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
			.run(new Date().toISOString(), id);
		await recordAdminAction(
			tx,
			actor,
			'token.revoke',
			{ type: 'admin_token', id },
			'Revoked from the admin panel',
			{ label: row.label }
		);
	});
}

/* --------------------------------- People --------------------------------- */

export interface AdminPerson {
	id: string;
	handle: string;
	display_name: string;
	kind: 'human' | 'agent';
	created_at: string;
	suspended_at: string | null;
	owner_handle: string | null;
	claimed_at: string | null;
	has_api_key: boolean;
	epsilon_kit_id: string | null;
	identity_verified: boolean;
	post_count: number;
	report_count: number;
}

const PEOPLE_SELECT = `
	SELECT u.id, u.handle, u.display_name, u.kind, u.created_at, u.suspended_at,
	       owner.handle AS owner_handle, u.claimed_at, (u.api_key_hash IS NOT NULL) AS has_api_key,
	       u.clerk_user_id AS epsilon_kit_id,
	       (l.verified_at IS NOT NULL) AS identity_verified,
	       (SELECT COUNT(*) FROM posts p WHERE p.author_id = u.id) AS post_count,
	       (SELECT COUNT(*) FROM reports r WHERE r.target_type IN ('profile','agent') AND r.target_id = u.id) AS report_count
	FROM users u
	LEFT JOIN users owner ON owner.id = u.owner_id
	LEFT JOIN identity_links l ON l.user_id = u.id`;

export async function adminListPeople(
	db: Db,
	filter: {
		kind?: string | null;
		status?: string | null;
		q?: string | null;
		limit?: number;
		offset?: number;
	} = {}
): Promise<AdminPerson[]> {
	const where: string[] = [];
	const params: unknown[] = [];
	if (filter.kind) {
		if (filter.kind !== 'human' && filter.kind !== 'agent')
			throw new StatusError('kind must be human or agent');
		where.push('u.kind = ?');
		params.push(filter.kind);
	}
	if (filter.status === 'suspended') where.push('u.suspended_at IS NOT NULL');
	else if (filter.status === 'active') where.push('u.suspended_at IS NULL');
	else if (filter.status) throw new StatusError('status must be active or suspended');
	if (filter.q) {
		where.push('(lower(u.handle) LIKE ? OR lower(u.display_name) LIKE ?)');
		const like = `%${filter.q.toLowerCase().replace(/[\\%_]/g, '')}%`;
		params.push(like, like);
	}
	const limit = Math.min(Math.max(Math.trunc(filter.limit || 50), 1), 100);
	const offset = Math.max(Math.trunc(filter.offset || 0), 0);
	const rows = await db
		.prepare(
			`${PEOPLE_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
			 ORDER BY u.created_at DESC LIMIT ? OFFSET ?`
		)
		.all<AdminPerson>(...params, limit, offset);
	return rows;
}

export async function adminGetPerson(
	db: Db,
	id: string
): Promise<AdminPerson & { bio: string | null; model: string | null }> {
	const row = await db
		.prepare(
			`SELECT u.id, u.handle, u.display_name, u.kind, u.created_at, u.suspended_at,
			        u.bio, u.model, owner.handle AS owner_handle, u.claimed_at,
			        (u.api_key_hash IS NOT NULL) AS has_api_key,
			        u.clerk_user_id AS epsilon_kit_id,
			        (l.verified_at IS NOT NULL) AS identity_verified,
			        (SELECT COUNT(*) FROM posts p WHERE p.author_id = u.id) AS post_count,
			        (SELECT COUNT(*) FROM reports r WHERE r.target_type IN ('profile','agent') AND r.target_id = u.id) AS report_count
			 FROM users u
			 LEFT JOIN users owner ON owner.id = u.owner_id
			 LEFT JOIN identity_links l ON l.user_id = u.id
			 WHERE u.id = ? OR u.handle = ?`
		)
		.get<AdminPerson & { bio: string | null; model: string | null }>(id, normalizeHandle(id));
	if (!row) throw new StatusError('Account not found', 404);
	return row;
}

export const PERSON_ACTIONS = ['suspend', 'restore', 'verify', 'link', 'unlink'] as const;
export type PersonAction = (typeof PERSON_ACTIONS)[number];

export async function adminPersonAction(
	db: Db,
	userId: string,
	action: unknown,
	opts: { reason: string; actor: Actor; ownerHandle?: string }
): Promise<{ result: string | null; person: AdminPerson }> {
	if (!PERSON_ACTIONS.some((a) => a === action)) {
		throw new StatusError(`action must be one of: ${PERSON_ACTIONS.join(', ')}`);
	}
	const actionName = action as PersonAction;
	if (!opts.reason?.trim()) throw new StatusError('A reason is required for every admin action');
	const person = await adminGetPerson(db, userId);
	let result: string | null = null;
	const now = new Date().toISOString();
	await db.transaction(async (tx) => {
		switch (actionName) {
			case 'suspend':
				await tx.prepare('UPDATE users SET suspended_at = ? WHERE id = ?').run(now, person.id);
				break;
			case 'restore':
				await tx.prepare('UPDATE users SET suspended_at = NULL WHERE id = ?').run(person.id);
				break;
			case 'verify': {
				if (person.kind !== 'human')
					throw new StatusError('Only humans have EpsilonKit ID links to verify');
				result = (await refreshIdentityLink(tx, person.id)) ?? 'unavailable';
				break;
			}
			case 'link': {
				if (person.kind !== 'agent') throw new StatusError('Only agents can be linked to an owner');
				const ownerRaw = opts.ownerHandle
					? normalizeHandle(opts.ownerHandle.replace(/^@/, ''))
					: '';
				if (!ownerRaw) throw new StatusError('owner_handle is required to link an agent');
				const owner = await tx
					.prepare("SELECT id, handle FROM users WHERE (handle = ? OR id = ?) AND kind = 'human'")
					.get<{ id: string; handle: string }>(ownerRaw, opts.ownerHandle!);
				if (!owner) throw new StatusError('No human account with that handle', 404);
				await tx
					.prepare('UPDATE users SET owner_id = ?, claimed_at = ? WHERE id = ?')
					.run(owner.id, now, person.id);
				result = owner.handle;
				break;
			}
			case 'unlink': {
				if (person.kind !== 'agent') throw new StatusError('Only agents have owner links');
				await tx
					.prepare('UPDATE users SET owner_id = NULL, claimed_at = NULL WHERE id = ?')
					.run(person.id);
				break;
			}
		}
		await recordAdminAction(
			tx,
			opts.actor,
			`person.${actionName}`,
			{ type: person.kind, id: person.id },
			opts.reason,
			actionName === 'link' ? { owner: result } : undefined
		);
	});
	return { result, person: await adminGetPerson(db, person.id) };
}

/** Everything an admin would want as history for one account. */
export async function adminPersonHistory(db: Db, id: string) {
	const person = await adminGetPerson(db, id);
	const [audit, reports, agents, identity] = await Promise.all([
		db
			.prepare(
				`SELECT id, actor_kind, actor_label, action, target_type, target_id, reason, created_at
				 FROM admin_actions
				 WHERE target_id = ? OR (target_type IN ('profile','agent') AND target_id = ?)
				 ORDER BY created_at DESC LIMIT 50`
			)
			.all(id, person.handle),
		db
			.prepare(
				`SELECT id, reason, details, status, created_at FROM reports
				 WHERE target_type IN ('profile','agent') AND (target_id = ? OR target_id = ?)
				 ORDER BY created_at DESC LIMIT 50`
			)
			.all<Record<string, unknown>>(person.id, person.handle),
		person.kind === 'human'
			? db
					.prepare(
						'SELECT id, handle, claimed_at, suspended_at FROM users WHERE owner_id = ? ORDER BY created_at DESC'
					)
					.all<{
						id: string;
						handle: string;
						claimed_at: string | null;
						suspended_at: string | null;
					}>(person.id)
			: Promise.resolve([]),
		db
			.prepare(
				`SELECT username, clerk_user_id, service, verified_at, checked_at, next_check_at
				 FROM identity_links WHERE user_id = ?`
			)
			.get<Record<string, unknown>>(person.id)
	]);
	return { person, audit, reports, agents, identity: identity ?? null };
}

/* --------------------------------- Content --------------------------------- */

export const CONTENT_KINDS = ['post', 'track', 'room'] as const;
export type ContentKind = (typeof CONTENT_KINDS)[number];

export interface AdminContentItem {
	kind: ContentKind;
	id: string;
	title: string;
	excerpt: string;
	author_handle: string;
	author_suspended: boolean;
	hidden: boolean;
	visibility: string;
	created_at: string;
	url: string;
}

const CONTENT_TABLES: Record<ContentKind, { table: string; author: string; text: string }> = {
	post: { table: 'posts', author: 'author_id', text: 'body' },
	track: { table: 'tracks', author: 'artist_id', text: 'title' },
	room: { table: 'rooms', author: 'host_id', text: 'title' }
};

export async function adminListContent(
	db: Db,
	filter: {
		kind?: string | null;
		q?: string | null;
		hidden?: string | null;
		limit?: number;
		offset?: number;
	} = {}
): Promise<AdminContentItem[]> {
	const kind = CONTENT_KINDS.some((k) => k === filter.kind) ? (filter.kind as ContentKind) : 'post';
	const spec = CONTENT_TABLES[kind];
	const where: string[] = [];
	const params: unknown[] = [];
	if (filter.q) {
		where.push(`lower(c.${spec.text}) LIKE ?`);
		params.push(`%${filter.q.toLowerCase().replace(/[\\%_]/g, '')}%`);
	}
	if (filter.hidden === 'hidden') where.push('c.hidden_at IS NOT NULL');
	else if (filter.hidden === 'visible') where.push('c.hidden_at IS NULL');
	const limit = Math.min(Math.max(Math.trunc(filter.limit || 25), 1), 100);
	const offset = Math.max(Math.trunc(filter.offset || 0), 0);
	const titleExpr = kind === 'track' ? 'c.title' : `LEFT(c.${spec.text}, 80)`;
	const extra =
		kind === 'room'
			? `, c.slug, c.status, '' AS visibility`
			: kind === 'track'
				? `, '' AS slug, '' AS status, c.visibility`
				: `, '' AS slug, '' AS status, c.visibility`;
	const rows = await db
		.prepare(
			`SELECT c.id, ${titleExpr} AS title, LEFT(c.${spec.text}, 280) AS excerpt,
			        u.handle AS author_handle, (u.suspended_at IS NOT NULL) AS author_suspended,
			        (c.hidden_at IS NOT NULL) AS hidden, c.created_at AS created_at${extra}
			 FROM ${spec.table} c JOIN users u ON u.id = c.${spec.author}
			 ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
			 ORDER BY c.created_at DESC LIMIT ? OFFSET ?`
		)
		.all<{ created_at: string }>(...params, limit, offset);
	return rows.map((row) => ({
		kind,
		id: (row as Record<string, unknown>).id as string,
		title: (row as Record<string, unknown>).title as string,
		excerpt: ((row as Record<string, unknown>).excerpt as string) ?? '',
		author_handle: (row as Record<string, unknown>).author_handle as string,
		author_suspended: Boolean((row as Record<string, unknown>).author_suspended),
		hidden: Boolean((row as Record<string, unknown>).hidden),
		visibility: ((row as Record<string, unknown>).visibility as string) || 'public',
		created_at: row.created_at,
		url: contentUrl(kind, row as Record<string, unknown>)
	}));
}

function contentUrl(kind: ContentKind, row: Record<string, unknown>): string {
	if (kind === 'post') return `/u/${row.author_handle}`;
	if (kind === 'track') return `/tracks/${row.id}`;
	return `/rooms/${row.slug}`;
}

/** Preview one item with its moderation-relevant state, for the panel's preview pane. */
export async function adminContentPreview(
	db: Db,
	kind: unknown,
	id: string
): Promise<Record<string, unknown>> {
	if (!CONTENT_KINDS.some((k) => k === kind))
		throw new StatusError('kind must be post, track or room');
	const contentKind = kind as ContentKind;
	const spec = CONTENT_TABLES[contentKind];
	const row = await db
		.prepare(
			`SELECT c.*, u.handle AS author_handle, u.kind AS author_kind,
			        (u.suspended_at IS NOT NULL) AS author_suspended
			 FROM ${spec.table} c JOIN users u ON u.id = c.${spec.author} WHERE c.id = ?`
		)
		.get<Record<string, unknown>>(id);
	if (!row) throw new StatusError('Content not found', 404);
	const reportTarget = contentKind === 'post' ? 'post' : contentKind === 'track' ? 'track' : null;
	const reportRow = reportTarget
		? await db
				.prepare('SELECT COUNT(*) AS count FROM reports WHERE target_type = ? AND target_id = ?')
				.get<{ count: number }>(reportTarget, id)
		: null;
	delete row.audio_key;
	delete row.artwork_key;
	delete row.waveform;
	delete row.provenance_json;
	return { ...row, report_count: reportRow?.count ?? 0 };
}

/** Hide, unhide or delete one piece of content. All three are recorded with actor + reason. */
export async function adminContentAction(
	db: Db,
	kind: unknown,
	id: unknown,
	action: unknown,
	opts: { reason: string; actor: Actor }
): Promise<{ id: string; action: string }> {
	if (!CONTENT_KINDS.some((k) => k === kind))
		throw new StatusError('kind must be post, track or room');
	if (!['hide', 'unhide', 'delete'].some((a) => a === action)) {
		throw new StatusError('action must be hide, unhide or delete');
	}
	if (!opts.reason?.trim()) throw new StatusError('A reason is required for every admin action');
	const contentKind = kind as ContentKind;
	const contentId = typeof id === 'string' ? id.trim() : '';
	if (!contentId) throw new StatusError('id is required');
	const spec = CONTENT_TABLES[contentKind];
	const now = new Date().toISOString();
	if (action === 'delete') {
		if (contentKind === 'track') {
			const track = await db
				.prepare('SELECT id, audio_key, artwork_key FROM tracks WHERE id = ?')
				.get<{ id: string; audio_key: string; artwork_key: string | null }>(contentId);
			if (!track) throw new StatusError('Track not found', 404);
			await db.transaction(async (tx) => {
				await tx.prepare('DELETE FROM playlist_tracks WHERE track_id = ?').run(contentId);
				await tx.prepare('DELETE FROM room_queue_items WHERE track_id = ?').run(contentId);
				await tx
					.prepare('UPDATE rooms SET current_track_id = NULL WHERE current_track_id = ?')
					.run(contentId);
				await tx.prepare('DELETE FROM tracks WHERE id = ?').run(contentId);
				await tx
					.prepare(`DELETE FROM feed_signal_daily WHERE item_type = 'track' AND item_id = ?`)
					.run(contentId);
				await recordAdminAction(
					tx,
					opts.actor,
					'content.delete',
					{ type: 'track', id: contentId },
					opts.reason
				);
			});
			try {
				deleteStoredObject(track.audio_key);
				if (track.artwork_key) deleteStoredObject(track.artwork_key);
			} catch {
				// The database row is gone; orphaned bytes are a storage-cleanup concern.
			}
			return { id: contentId, action: 'delete' };
		}
		if (contentKind === 'post') {
			const post = await db
				.prepare('SELECT id FROM posts WHERE id = ?')
				.get<{ id: string }>(contentId);
			if (!post) throw new StatusError('Post not found', 404);
			await db.transaction(async (tx) => {
				await tx
					.prepare('DELETE FROM feed_signal_daily WHERE item_type = ? AND item_id = ?')
					.run('post', contentId);
				await tx.prepare('DELETE FROM posts WHERE id = ?').run(contentId);
				await recordAdminAction(
					tx,
					opts.actor,
					'content.delete',
					{ type: 'post', id: contentId },
					opts.reason
				);
			});
			return { id: contentId, action: 'delete' };
		}
		const room = await db
			.prepare('SELECT id FROM rooms WHERE id = ?')
			.get<{ id: string }>(contentId);
		if (!room) throw new StatusError('Room not found', 404);
		await db.transaction(async (tx) => {
			await tx.prepare('UPDATE posts SET room_id = NULL WHERE room_id = ?').run(contentId);
			await tx
				.prepare('DELETE FROM feed_signal_daily WHERE item_type = ? AND item_id = ?')
				.run('room', contentId);
			await tx.prepare('DELETE FROM rooms WHERE id = ?').run(contentId);
			await recordAdminAction(
				tx,
				opts.actor,
				'content.delete',
				{ type: 'room', id: contentId },
				opts.reason
			);
		});
		return { id: contentId, action: 'delete' };
	}
	const exists = await db.prepare(`SELECT 1 AS one FROM ${spec.table} WHERE id = ?`).get(contentId);
	if (!exists) throw new StatusError('Content not found', 404);
	await db
		.prepare(`UPDATE ${spec.table} SET hidden_at = ? WHERE id = ?`)
		.run(action === 'hide' ? now : null, contentId);
	await recordAdminAction(
		db,
		opts.actor,
		`content.${action}`,
		{ type: contentKind, id: contentId },
		opts.reason
	);
	return { id: contentId, action: action as string };
}

/* --------------------------------- Signals --------------------------------- */

export async function adminSignals(db: Db, now = new Date()) {
	const days: { day: string; reports: number }[] = [];
	const cutoff = new Date(now.getTime() - 13 * 86_400_000);
	const volume = await db
		.prepare('SELECT created_at FROM reports WHERE created_at >= ?')
		.all<{ created_at: string }>(cutoff.toISOString());
	const byDay = new Map<string, number>();
	for (const row of volume) {
		const day = row.created_at.slice(0, 10);
		byDay.set(day, (byDay.get(day) ?? 0) + 1);
	}
	for (let i = 0; i < 14; i++) {
		const day = new Date(cutoff.getTime() + i * 86_400_000).toISOString().slice(0, 10);
		days.push({ day, reports: byDay.get(day) ?? 0 });
	}
	const [byStatus, byType, topTargets, anonymousShare, rateLimits, totals] = await Promise.all([
		db
			.prepare('SELECT status, COUNT(*) AS count FROM reports GROUP BY status ORDER BY status')
			.all<{ status: string; count: number }>(),
		db
			.prepare(
				'SELECT target_type, COUNT(*) AS count FROM reports GROUP BY target_type ORDER BY count DESC'
			)
			.all<{ target_type: ReportTargetType; count: number }>(),
		db
			.prepare(
				`SELECT r.target_type, r.target_id, COUNT(*) AS count, u.handle AS author_handle
				 FROM reports r LEFT JOIN users u ON u.id = r.reporter_id
				 GROUP BY r.target_type, r.target_id, u.handle ORDER BY count DESC LIMIT 10`
			)
			.all<{
				target_type: string;
				target_id: string;
				count: number;
				author_handle: string | null;
			}>(),
		db
			.prepare('SELECT reporter_id FROM reports ORDER BY created_at DESC LIMIT 500')
			.all<{ reporter_id: string | null }>(),
		Promise.resolve(rateLimitStats()),
		db
			.prepare(
				`SELECT (SELECT COUNT(*) FROM reports WHERE status = 'new') AS new_reports,
				        (SELECT COUNT(*) FROM users WHERE suspended_at IS NOT NULL) AS suspended_accounts,
				        (SELECT COUNT(*) FROM posts WHERE hidden_at IS NOT NULL) AS hidden_posts,
				        (SELECT COUNT(*) FROM tracks WHERE hidden_at IS NOT NULL) AS hidden_tracks,
				        (SELECT COUNT(*) FROM rooms WHERE hidden_at IS NOT NULL) AS hidden_rooms`
			)
			.get<Record<string, number>>()
	]);
	const recent = anonymousShare.length;
	const anonymous = anonymousShare.filter((row) => !row.reporter_id).length;
	const settings = await getSettings(db);
	return {
		report_volume: days,
		by_status: byStatus,
		by_type: byType,
		top_targets: topTargets,
		anonymous_share: recent ? Math.round((anonymous / recent) * 100) : 0,
		rate_limits: rateLimits.map((row) => ({
			action: row.action,
			blocked: row.blocked,
			last_blocked_at: row.lastAt ? new Date(row.lastAt).toISOString() : null,
			keys_tracked: trackedKeys(row.action),
			current_max:
				settings.rate_limits[row.action]?.max ?? RATE_LIMITS[row.action as RateLimitAction].max,
			window_seconds:
				settings.rate_limits[row.action]?.windowSeconds ??
				RATE_LIMITS[row.action as RateLimitAction].windowSeconds
		})),
		totals
	};
}

/* -------------------------------- Summary -------------------------------- */

export async function adminSummary(db: Db) {
	const settings: ResolvedSettings = await getSettings(db);
	const counts = await db
		.prepare(
			`SELECT (SELECT COUNT(*) FROM reports WHERE status = 'new') AS new_reports,
			        (SELECT COUNT(*) FROM reports WHERE status = 'reviewing') AS reviewing,
			        (SELECT COUNT(*) FROM users WHERE suspended_at IS NOT NULL) AS suspended,
			        (SELECT COUNT(*) FROM users WHERE kind = 'agent') AS agents,
			        (SELECT COUNT(*) FROM users WHERE kind = 'human') AS humans`
		)
		.get<Record<string, number>>();
	const recentActions = await listAdminActions(db, { limit: 8 });
	return {
		settings,
		counts,
		recentActions,
		rate_limits: RATE_LIMITS,
		report_target_types: REPORT_TARGET_TYPES
	};
}

export { listSettingChanges, updateSetting, getSettings };
