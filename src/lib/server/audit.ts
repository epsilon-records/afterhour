import { randomUUID } from 'node:crypto';
import type { Db } from './db';
import type { Actor } from './settings';

/**
 * The admin audit trail. Every moderation or configuration action performed from the
 * admin panel or the operator API is recorded here with who, when, against what, and why.
 */

export interface AdminActionEntry {
	id: string;
	actor_kind: Actor['kind'];
	actor_user_id: string | null;
	actor_label: string;
	action: string;
	target_type: string | null;
	target_id: string | null;
	reason: string | null;
	detail: string | null;
	created_at: string;
}

/** Insert one audit row. Pass the surrounding transaction so the record cannot be lost. */
export async function recordAdminAction(
	db: Db,
	actor: Actor,
	action: string,
	target: { type?: string | null; id?: string | null } = {},
	reason?: string | null,
	detail?: unknown
): Promise<void> {
	await db
		.prepare(
			`INSERT INTO admin_actions
			 (id, actor_kind, actor_user_id, actor_label, action, target_type, target_id, reason, detail, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
		)
		.run(
			'aa_' + randomUUID(),
			actor.kind,
			actor.userId ?? null,
			actor.label.slice(0, 120),
			action.slice(0, 80),
			target.type ?? null,
			target.id ?? null,
			reason?.trim() ? reason.trim().slice(0, 500) : null,
			detail === undefined ? null : JSON.stringify(detail).slice(0, 4000),
			new Date().toISOString()
		);
}

export async function listAdminActions(
	db: Db,
	filter: { action?: string | null; target?: string | null; limit?: number; offset?: number } = {}
): Promise<AdminActionEntry[]> {
	const where: string[] = [];
	const params: unknown[] = [];
	if (filter.action) {
		where.push('action LIKE ?');
		params.push(`${filter.action}%`);
	}
	if (filter.target) {
		where.push('(target_id = ? OR target_type = ?)');
		params.push(filter.target, filter.target);
	}
	const limit = Math.min(Math.max(Math.trunc(filter.limit || 50), 1), 200);
	const offset = Math.max(Math.trunc(filter.offset || 0), 0);
	return db
		.prepare(
			`SELECT id, actor_kind, actor_user_id, actor_label, action, target_type, target_id,
			        reason, detail, created_at
			 FROM admin_actions ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
			 ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`
		)
		.all<AdminActionEntry>(...params, limit, offset);
}
