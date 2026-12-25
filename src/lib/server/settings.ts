import { randomUUID } from 'node:crypto';
import type { Db } from './db';
import { RATE_LIMITS, setRateLimitOverrides, type RateLimitAction } from './rateLimit';
import { StatusError } from './errors';

/**
 * Server configuration with change history. Environment variables provide the defaults;
 * the admin panel (and the operator API) can override them at runtime. Every override is
 * stored in `admin_settings` and every write appends to `admin_setting_changes`, so a change
 * can always be traced back to who made it, when, and why.
 */

export const SETTINGS_KEYS = ['signup_open', 'rate_limits', 'feature_flags', 'quests'] as const;
export type SettingsKey = (typeof SETTINGS_KEYS)[number];

export type Actor = { kind: 'session' | 'operator_token'; userId?: string | null; label: string };

export interface RateLimitOverride {
	max: number;
	windowSeconds: number;
}

export interface QuestSettings {
	enabled: boolean;
	streak_days: number;
	min_account_age_hours: number;
	monthly_budget_sats: number;
}

export interface ResolvedSettings {
	signup_open: boolean;
	rate_limits: Partial<Record<RateLimitAction, RateLimitOverride>>;
	feature_flags: Record<string, boolean>;
	quests: QuestSettings;
}

/**
 * Keys mirror the quests module (AFTERHOUR_QUEST, STREAK_QUEST_DAYS,
 * REWARD_MIN_ACCOUNT_AGE_HOURS, AFTERHOUR_LIGHTNING_MONTHLY_BUDGET_SATS) so a
 * panel override maps one-to-one onto what the quest code reads at startup.
 */
const QUEST_DEFAULTS: QuestSettings = {
	enabled: false,
	streak_days: 3,
	min_account_age_hours: 24,
	monthly_budget_sats: 100_000
};

function envFlag(name: string, fallback: boolean): boolean {
	const raw = process.env[name]?.trim().toLowerCase();
	if (raw === 'true' || raw === '1') return true;
	if (raw === 'false' || raw === '0') return false;
	return fallback;
}

export function defaultSettings(): ResolvedSettings {
	return {
		signup_open: envFlag('AFTERHOUR_SIGNUP_OPEN', true),
		rate_limits: {},
		feature_flags: {},
		quests: { ...QUEST_DEFAULTS }
	};
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
	const n = typeof value === 'number' ? Math.round(value) : Number(value);
	if (!Number.isFinite(n)) return fallback;
	return Math.min(Math.max(n, min), max);
}

function parseOverrideRateLimits(raw: unknown): ResolvedSettings['rate_limits'] {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
	const out: ResolvedSettings['rate_limits'] = {};
	for (const [action, value] of Object.entries(raw as Record<string, unknown>)) {
		if (!(action in RATE_LIMITS)) {
			throw new StatusError(`Unknown rate-limited action "${action}"`);
		}
		if (!value || typeof value !== 'object') {
			throw new StatusError(`Override for "${action}" must be an object`);
		}
		const { max, windowSeconds } = value as Record<string, unknown>;
		out[action as RateLimitAction] = {
			max: clampInt(max, 1, 1_000_000, RATE_LIMITS[action as RateLimitAction].max),
			windowSeconds: clampInt(
				windowSeconds,
				1,
				86_400,
				RATE_LIMITS[action as RateLimitAction].windowSeconds
			)
		};
	}
	return out;
}

function parseFeatureFlags(raw: unknown): Record<string, boolean> {
	if (raw === undefined) return {};
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
		throw new StatusError('feature_flags must be an object of name: boolean');
	}
	const out: Record<string, boolean> = {};
	for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
		if (typeof value !== 'boolean') throw new StatusError(`Flag "${name}" must be a boolean`);
		if (!/^[a-z0-9_.-]{1,64}$/.test(name)) throw new StatusError(`Invalid flag name "${name}"`);
		out[name] = value;
	}
	return out;
}

function parseQuests(raw: unknown): QuestSettings {
	if (raw === undefined) return { ...QUEST_DEFAULTS };
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
		throw new StatusError('quests must be an object');
	}
	const q = raw as Record<string, unknown>;
	if (typeof q.enabled !== 'boolean') throw new StatusError('quests.enabled must be a boolean');
	return {
		enabled: q.enabled,
		streak_days: clampInt(q.streak_days, 1, 30, QUEST_DEFAULTS.streak_days),
		min_account_age_hours: clampInt(
			q.min_account_age_hours,
			0,
			24 * 90,
			QUEST_DEFAULTS.min_account_age_hours
		),
		monthly_budget_sats: clampInt(
			q.monthly_budget_sats,
			0,
			100_000_000,
			QUEST_DEFAULTS.monthly_budget_sats
		)
	};
}

export function validateSettingValue(key: string, value: unknown): unknown {
	switch (key) {
		case 'signup_open':
			if (typeof value !== 'boolean') throw new StatusError('signup_open must be a boolean');
			return value;
		case 'rate_limits':
			return parseOverrideRateLimits(value);
		case 'feature_flags':
			return parseFeatureFlags(value);
		case 'quests':
			return parseQuests(value);
		default:
			throw new StatusError(`Unknown setting "${key}". Allowed: ${SETTINGS_KEYS.join(', ')}`);
	}
}

/** Read stored overrides and merge them over the environment defaults. */
export async function getSettings(db: Db): Promise<ResolvedSettings> {
	const rows = await db.prepare('SELECT key, value FROM admin_settings').all<{
		key: SettingsKey;
		value: string;
	}>();
	const stored = new Map<string, unknown>();
	for (const row of rows) {
		try {
			stored.set(row.key, JSON.parse(row.value));
		} catch {
			// A corrupt row falls back to the default rather than taking the panel down.
		}
	}
	const resolved = defaultSettings();
	if (stored.has('signup_open')) resolved.signup_open = stored.get('signup_open') === true;
	const flags = parseFeatureFlags(stored.get('feature_flags'));
	if (Object.keys(flags).length) resolved.feature_flags = flags;
	const quests = parseQuests(stored.get('quests'));
	if (stored.has('quests')) resolved.quests = quests;
	const overrides = parseOverrideRateLimits(stored.get('rate_limits'));
	if (Object.keys(overrides).length) resolved.rate_limits = overrides;
	setRateLimitOverrides(resolved.rate_limits);
	return resolved;
}

export interface SettingChange {
	id: string;
	key: string;
	old_value: string | null;
	new_value: string | null;
	actor_kind: Actor['kind'];
	actor_label: string;
	reason: string | null;
	created_at: string;
}

/** Apply an override, record the change with actor + reason, and return the new value. */
export async function updateSetting(
	db: Db,
	key: string,
	value: unknown,
	actor: Actor,
	reason?: string
): Promise<unknown> {
	if (!SETTINGS_KEYS.some((k) => k === key)) {
		throw new StatusError(`Unknown setting "${key}". Allowed: ${SETTINGS_KEYS.join(', ')}`);
	}
	const clean = validateSettingValue(key, value);
	if (!reason || !reason.trim()) {
		throw new StatusError('A reason is required for configuration changes');
	}
	const previous = await db
		.prepare('SELECT value FROM admin_settings WHERE key = ?')
		.get<{ value: string }>(key);
	const next = JSON.stringify(clean);
	const now = new Date().toISOString();
	await db.transaction(async (tx) => {
		await tx
			.prepare(
				`INSERT INTO admin_settings (key, value, updated_by, updated_at)
				 VALUES (?, ?, ?, ?)
				 ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value,
				   updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`
			)
			.run(key, next, actor.label, now);
		await tx
			.prepare(
				`INSERT INTO admin_setting_changes
				 (id, key, old_value, new_value, actor_kind, actor_label, reason, created_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
			)
			.run(
				'sc_' + randomUUID(),
				key,
				previous?.value ?? null,
				next,
				actor.kind,
				actor.label,
				reason.trim().slice(0, 500),
				now
			);
	});
	if (key === 'rate_limits') setRateLimitOverrides(clean as ResolvedSettings['rate_limits']);
	return clean;
}

export async function listSettingChanges(
	db: Db,
	filter: { key?: string | null; limit?: number } = {}
): Promise<SettingChange[]> {
	const limit = Math.min(Math.max(Math.trunc(filter.limit || 50), 1), 200);
	const where = filter.key ? 'WHERE key = ?' : '';
	const params = filter.key ? [filter.key] : [];
	return db
		.prepare(
			`SELECT id, key, old_value, new_value, actor_kind, actor_label, reason, created_at
			 FROM admin_setting_changes ${where}
			 ORDER BY created_at DESC, id DESC LIMIT ?`
		)
		.all<SettingChange>(...params, limit);
}

/** Whether new agent registrations / first-time human signups are currently open. */
export async function signupOpen(db: Db): Promise<boolean> {
	const row = await db
		.prepare("SELECT value FROM admin_settings WHERE key = 'signup_open'")
		.get<{ value: string }>();
	if (row) {
		try {
			return JSON.parse(row.value) === true;
		} catch {
			/* fall through to the env default */
		}
	}
	return defaultSettings().signup_open;
}
