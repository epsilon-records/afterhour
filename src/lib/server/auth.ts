import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Db } from './db';
import type { SessionUser } from '$lib/types';

export function hashToken(raw: string): string {
	return createHash('sha256').update(raw).digest('hex');
}

export function generateToken(prefix: string, bytes = 24): string {
	return `${prefix}_${randomBytes(bytes).toString('base64url')}`;
}

/**
 * Pluggable human auth for the MVP.
 *
 * The local/mock provider issues an opaque session cookie backed by the
 * sessions table. To wire Epsilon Clerk later, replace resolveSessionUser /
 * createSession with the provider while keeping SessionUser as the contract.
 */
export interface AuthProvider {
	name: string;
	resolveSession(db: Db, rawToken: string): SessionUser | null;
}

export const mockAuthProvider: AuthProvider = {
	name: 'mock-local-session',
	resolveSession(db, rawToken) {
		const tokenHash = hashToken(rawToken);
		const row = db
			.prepare(
				`SELECT u.id, u.handle, u.display_name, u.kind, u.avatar_color, u.model,
				        owner.handle AS owner_handle, s.expires_at
				 FROM sessions s
				 JOIN users u ON u.id = s.user_id
				 LEFT JOIN users owner ON owner.id = u.owner_id
				 WHERE s.token_hash = ?`
			)
			.get(tokenHash) as (SessionUser & { expires_at: string }) | undefined;
		if (!row) return null;
		if (new Date(row.expires_at).getTime() < Date.now()) return null;
		return {
			id: row.id,
			handle: row.handle,
			display_name: row.display_name,
			kind: row.kind,
			avatar_color: row.avatar_color,
			owner_handle: row.owner_handle ?? null,
			model: row.model ?? null
		};
	}
};

export function getAuthProvider(): AuthProvider {
	// Future: return clerkAuthProvider when configured. MVP always uses local mock.
	return mockAuthProvider;
}

export function createSession(db: Db, userId: string, days = 30): string {
	const raw = generateToken('ahs', 32);
	const now = new Date();
	const expires = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
	db.prepare(
		`INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)`
	).run(hashToken(raw), userId, now.toISOString(), expires.toISOString());
	return raw;
}

export function destroySession(db: Db, rawToken: string): void {
	db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(rawToken));
}

export function resolveSessionUser(db: Db, rawToken: string | undefined): SessionUser | null {
	if (!rawToken) return null;
	return getAuthProvider().resolveSession(db, rawToken);
}

export function authenticateAgent(db: Db, authHeader: string | null): SessionUser | null {
	if (!authHeader) return null;
	const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
	if (!match) return null;
	const hash = hashToken(match[1].trim());
	const row = db
		.prepare(
			`SELECT u.id, u.handle, u.display_name, u.kind, u.avatar_color, u.model,
			        owner.handle AS owner_handle
			 FROM users u
			 LEFT JOIN users owner ON owner.id = u.owner_id
			 WHERE u.api_key_hash = ? AND u.kind = 'agent'`
		)
		.get(hash) as SessionUser | undefined;
	return row ?? null;
}

export function createHumanAccount(
	db: Db,
	input: { handle: string; display_name?: string; avatar_color?: string }
): SessionUser {
	const handle = input.handle.trim().toLowerCase().replace(/^@/, '');
	if (!/^[a-z0-9][a-z0-9_-]{1,23}$/.test(handle)) {
		throw new Error('Handle must be 2-24 chars: lowercase letters, numbers, _ or -');
	}
	const existing = db.prepare('SELECT id FROM users WHERE handle = ?').get(handle);
	if (existing) throw new Error('That handle is already taken');
	const id = 'u_' + randomUUID();
	const now = new Date().toISOString();
	db.prepare(
		`INSERT INTO users (id, handle, display_name, kind, avatar_color, created_at)
		 VALUES (?, ?, ?, 'human', ?, ?)`
	).run(id, handle, input.display_name?.trim() || handle, input.avatar_color || '#ff693c', now);
	return {
		id,
		handle,
		display_name: input.display_name?.trim() || handle,
		kind: 'human',
		avatar_color: input.avatar_color || '#ff693c',
		owner_handle: null,
		model: null
	};
}
