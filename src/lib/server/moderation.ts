import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Db } from './db';
import { StatusError } from './errors';
import { normalizeHandle } from './handles';
import { recordAdminAction } from './audit';
import type { Actor } from './settings';
import {
	REPORT_DETAILS_MAX,
	REPORT_REASONS,
	REPORT_STATUSES,
	REPORT_TARGET_TYPES,
	type ReportStatus,
	type ReportTargetType
} from '$lib/reports';

export const REPORT_DUPLICATE_WINDOW_SECONDS = 24 * 60 * 60;

/** Per-process salt: raw IPs are never stored and the stored value cannot be reversed. */
const ANON_SALT = randomBytes(32);

export interface ReportTarget {
	id: string;
	/** Table holding the content, or null when the target is a profile/agent. */
	table: 'posts' | 'tracks' | 'track_comments' | 'replies' | 'wall_posts' | null;
	author_id: string;
	author_handle: string;
	excerpt: string;
	hidden: boolean;
	author_suspended: boolean;
}

const CONTENT = {
	posts: { author: 'author_id', text: 'body', isPrivate: "c.visibility <> 'public'" },
	tracks: { author: 'artist_id', text: 'title', isPrivate: "c.visibility <> 'public'" },
	track_comments: { author: 'user_id', text: 'body', isPrivate: 'FALSE' },
	replies: { author: 'author_id', text: 'body', isPrivate: 'FALSE' },
	wall_posts: { author: 'author_id', text: 'body', isPrivate: 'FALSE' }
} as const;

type ResolvedTarget = ReportTarget & { is_private: boolean };

/** Look up a target. "comment" covers track comments, post replies and wall notes. */
async function resolveTarget(
	db: Db,
	type: ReportTargetType,
	id: string
): Promise<ResolvedTarget | null> {
	if (type === 'profile' || type === 'agent') {
		const row = await db
			.prepare(
				`SELECT id, handle, display_name, suspended_at FROM users
				 WHERE (id = ? OR handle = ?) ${type === 'agent' ? "AND kind = 'agent'" : ''}
				 ORDER BY (id = ?) DESC LIMIT 1`
			)
			.get<{ id: string; handle: string; display_name: string; suspended_at: string | null }>(
				id,
				normalizeHandle(id),
				id
			);
		if (!row) return null;
		return {
			id: row.id,
			table: null,
			author_id: row.id,
			author_handle: row.handle,
			excerpt: row.display_name,
			hidden: false,
			author_suspended: Boolean(row.suspended_at),
			is_private: false
		};
	}
	const tables =
		type === 'post'
			? (['posts'] as const)
			: type === 'track'
				? (['tracks'] as const)
				: (['track_comments', 'replies', 'wall_posts'] as const);
	for (const table of tables) {
		const { author, text, isPrivate } = CONTENT[table];
		const row = await db
			.prepare(
				`SELECT c.id, c.${author} AS author_id, c.${text} AS excerpt, u.handle AS author_handle,
				        c.hidden_at IS NOT NULL AS hidden, u.suspended_at IS NOT NULL AS author_suspended,
				        ${isPrivate} AS is_private
				 FROM ${table} c JOIN users u ON u.id = c.${author} WHERE c.id = ?`
			)
			.get<Omit<ResolvedTarget, 'table'>>(id);
		if (row) return { ...row, table, excerpt: row.excerpt.slice(0, 280) };
	}
	return null;
}

export interface CreateReportInput {
	target_type?: unknown;
	target_id?: unknown;
	reason?: unknown;
	details?: unknown;
}

/** Stable identity used to collapse repeat reports: the account, or a salted IP hash. */
export function reporterKey(reporterId: string | null, ip: string): string {
	return reporterId
		? `user:${reporterId}`
		: `anon:${createHmac('sha256', ANON_SALT).update(ip).digest('hex')}`;
}

export async function createReport(
	db: Db,
	input: CreateReportInput,
	reporter: { id: string | null; key: string }
): Promise<{ id: string; duplicate: boolean }> {
	const type = REPORT_TARGET_TYPES.find((t) => t === input.target_type);
	if (!type) {
		throw new StatusError(`target_type must be one of: ${REPORT_TARGET_TYPES.join(', ')}`);
	}
	const targetId = typeof input.target_id === 'string' ? input.target_id.trim() : '';
	if (!targetId) throw new StatusError('target_id is required');
	const reason = REPORT_REASONS.find((r) => r.value === input.reason)?.value;
	if (!reason) {
		throw new StatusError(
			`reason must be one of: ${REPORT_REASONS.map((r) => r.value).join(', ')}`
		);
	}
	const rawDetails = input.details ?? '';
	if (typeof rawDetails !== 'string') throw new StatusError('details must be text');
	const details = rawDetails.trim();
	if (details.length > REPORT_DETAILS_MAX) {
		throw new StatusError(`details must be ${REPORT_DETAILS_MAX} characters or fewer`);
	}
	const target = await resolveTarget(db, type, targetId);
	// Anything the reporter could not have seen is reported as missing rather than confirmed.
	if (
		!target ||
		target.hidden ||
		target.author_suspended ||
		(target.is_private && target.author_id !== reporter.id)
	) {
		throw new StatusError('Report target not found', 404);
	}
	const now = new Date();
	const since = new Date(now.getTime() - REPORT_DUPLICATE_WINDOW_SECONDS * 1000).toISOString();
	const existing = await db
		.prepare(
			`SELECT id FROM reports
			 WHERE reporter_key = ? AND target_type = ? AND target_id = ? AND reason = ? AND created_at > ?
			 LIMIT 1`
		)
		.get<{ id: string }>(reporter.key, type, target.id, reason, since);
	if (existing) return { id: existing.id, duplicate: true };
	const id = 'rp_' + randomUUID();
	await db
		.prepare(
			`INSERT INTO reports
			 (id, reporter_id, reporter_key, target_type, target_id, reason, details, status, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, 'new', ?, ?)`
		)
		.run(
			id,
			reporter.id,
			reporter.key,
			type,
			target.id,
			reason,
			details || null,
			now.toISOString(),
			now.toISOString()
		);
	return { id, duplicate: false };
}

/* ------------------------------- Admin side ------------------------------- */

/**
 * Operator authentication for /api/admin/*. Accepts the AFTERHOUR_ADMIN_TOKEN bearer token or a
 * token rotated from the admin panel (stored hashed in `admin_tokens`). Returns the actor so the
 * action can be attributed in the audit log. Throws 503 when nothing is configured, 401 otherwise.
 */
export async function requireAdmin(request: Request, db: Db): Promise<Actor> {
	const raw = /^Bearer\s+(.+)$/i
		.exec(request.headers.get('authorization')?.trim() ?? '')?.[1]
		?.trim();
	const expected = process.env.AFTERHOUR_ADMIN_TOKEN?.trim();
	const issued = Boolean(
		await db.prepare('SELECT 1 AS one FROM admin_tokens WHERE revoked_at IS NULL').get()
	);
	if (!expected && !issued) throw new StatusError('Admin moderation is not configured', 503);
	if (!raw) throw new StatusError('Invalid or missing admin token', 401);
	if (expected) {
		const digest = (value: string) => createHash('sha256').update(value).digest();
		if (timingSafeEqual(digest(raw), digest(expected))) {
			return { kind: 'operator_token', userId: null, label: 'env:AFTERHOUR_ADMIN_TOKEN' };
		}
	}
	const row = await db
		.prepare('SELECT id, label FROM admin_tokens WHERE token_hash = ? AND revoked_at IS NULL')
		.get<{ id: string; label: string }>(createHash('sha256').update(raw).digest('hex'));
	if (!row) throw new StatusError('Invalid or missing admin token', 401);
	await db
		.prepare('UPDATE admin_tokens SET last_used_at = ? WHERE id = ?')
		.run(new Date().toISOString(), row.id);
	return { kind: 'operator_token', userId: null, label: `token:${row.label}` };
}

export interface AdminReport {
	id: string;
	reporter_id: string | null;
	reporter_handle: string | null;
	target_type: ReportTargetType;
	target_id: string;
	reason: string;
	details: string | null;
	status: ReportStatus;
	created_at: string;
	updated_at: string;
	/** Current state of the reported content; null if it no longer exists. */
	target: Omit<ReportTarget, 'table' | 'id'> | null;
}

const REPORT_SELECT = `
	SELECT r.id, r.reporter_id, u.handle AS reporter_handle, r.target_type, r.target_id,
	       r.reason, r.details, r.status, r.created_at, r.updated_at
	FROM reports r LEFT JOIN users u ON u.id = r.reporter_id`;

async function withTarget(db: Db, row: Omit<AdminReport, 'target'>): Promise<AdminReport> {
	const target = await resolveTarget(db, row.target_type, row.target_id);
	return {
		...row,
		target: target && {
			author_id: target.author_id,
			author_handle: target.author_handle,
			excerpt: target.excerpt,
			hidden: target.hidden,
			author_suspended: target.author_suspended
		}
	};
}

export async function listReports(
	db: Db,
	filter: {
		status?: string | null;
		targetType?: string | null;
		limit?: number;
		offset?: number;
	} = {}
): Promise<AdminReport[]> {
	const where: string[] = [];
	const params: unknown[] = [];
	if (filter.status) {
		if (!REPORT_STATUSES.some((s) => s === filter.status)) {
			throw new StatusError(`status must be one of: ${REPORT_STATUSES.join(', ')}`);
		}
		where.push('r.status = ?');
		params.push(filter.status);
	}
	if (filter.targetType) {
		if (!REPORT_TARGET_TYPES.some((t) => t === filter.targetType)) {
			throw new StatusError(`target_type must be one of: ${REPORT_TARGET_TYPES.join(', ')}`);
		}
		where.push('r.target_type = ?');
		params.push(filter.targetType);
	}
	const limit = Math.min(Math.max(Math.trunc(filter.limit || 50), 1), 100);
	const offset = Math.max(Math.trunc(filter.offset || 0), 0);
	const rows = await db
		.prepare(
			`${REPORT_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
			 ORDER BY r.created_at DESC, r.id DESC LIMIT ? OFFSET ?`
		)
		.all<Omit<AdminReport, 'target'>>(...params, limit, offset);
	return Promise.all(rows.map((row) => withTarget(db, row)));
}

export const MODERATION_ACTIONS = ['hide', 'unhide', 'suspend', 'unsuspend'] as const;

/**
 * Change a report's status and/or act on its target. hide/unhide toggle the reported
 * content; suspend/unsuspend toggle its author (or the reported profile). Nothing is deleted.
 * Every action is written to the admin audit log with actor and reason.
 */
export async function moderateReport(
	db: Db,
	reportId: string,
	input: { status?: unknown; action?: unknown; reason?: unknown; actor?: Actor }
): Promise<AdminReport> {
	const status = REPORT_STATUSES.find((s) => s === input.status);
	const action = MODERATION_ACTIONS.find((a) => a === input.action);
	if (input.status !== undefined && !status) {
		throw new StatusError(`status must be one of: ${REPORT_STATUSES.join(', ')}`);
	}
	if (input.action !== undefined && !action) {
		throw new StatusError(`action must be one of: ${MODERATION_ACTIONS.join(', ')}`);
	}
	if (!status && !action) throw new StatusError('status or action is required');
	const find = () =>
		db.prepare(`${REPORT_SELECT} WHERE r.id = ?`).get<Omit<AdminReport, 'target'>>(reportId);
	const report = await find();
	if (!report) throw new StatusError('Report not found', 404);
	const target = action ? await resolveTarget(db, report.target_type, report.target_id) : null;
	if (action && !target) throw new StatusError('Report target no longer exists', 404);
	const hiding = action === 'hide' || action === 'unhide';
	if (hiding && !target?.table) {
		throw new StatusError('Profiles cannot be hidden; use suspend instead');
	}
	const reason = typeof input.reason === 'string' ? input.reason.trim().slice(0, 500) : '';
	const actor: Actor = input.actor ?? {
		kind: 'operator_token',
		userId: null,
		label: 'env:AFTERHOUR_ADMIN_TOKEN'
	};
	const now = new Date().toISOString();
	await db.transaction(async (tx) => {
		if (target && hiding) {
			await tx
				.prepare(`UPDATE ${target.table} SET hidden_at = ? WHERE id = ?`)
				.run(action === 'hide' ? now : null, target.id);
		} else if (target) {
			await tx
				.prepare('UPDATE users SET suspended_at = ? WHERE id = ?')
				.run(action === 'suspend' ? now : null, target.author_id);
		}
		await tx
			.prepare('UPDATE reports SET status = ?, updated_at = ? WHERE id = ?')
			.run(status ?? report.status, now, report.id);
		if (action) {
			await recordAdminAction(
				tx,
				actor,
				`report.${action}`,
				{
					type: hiding ? report.target_type : 'profile',
					id: hiding ? target!.id : target!.author_id
				},
				reason,
				{ report_id: report.id, status: status ?? report.status }
			);
		} else if (status && status !== report.status) {
			await recordAdminAction(
				tx,
				actor,
				`report_status.${status}`,
				{ type: report.target_type, id: report.target_id },
				reason,
				{ report_id: report.id, previous_status: report.status }
			);
		}
	});
	return withTarget(db, (await find())!);
}
