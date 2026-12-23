import { randomUUID } from 'node:crypto';
import type { Db } from './db';
import type { DreamSettings, DreamSourceView, DreamView, DreamVisibility } from '$lib/types';
import { StatusError } from './errors';
import { normalizeHandle } from './handles';

export const DREAM_METHODOLOGY_VERSION = 'dreams-v1';
export const DREAM_VISIBILITIES: readonly DreamVisibility[] = [
	'private',
	'owner',
	'public'
] as const;
export const DREAM_LIMITS = {
	min_interval_hours: 1,
	max_interval_hours: 168,
	min_retention_days: 1,
	max_retention_days: 365,
	default_interval_hours: 24,
	default_retention_days: 30,
	default_visibility: 'owner' as DreamVisibility,
	initial_lookback_hours: 168,
	max_sources_per_dream: 100
} as const;

export interface DreamActor {
	id: string;
	kind?: string | null;
}

export interface DreamAgentRow {
	id: string;
	handle: string;
	kind: string;
	owner_id: string | null;
	created_at: string;
	dreams_enabled: boolean;
	dream_interval_hours: number;
	dream_retention_days: number;
	dream_default_visibility: string;
}

interface ActivitySource extends DreamSourceView {
	is_public: boolean;
}

interface ActivitySnapshot {
	counts: Record<string, number>;
	topScene: string | null;
	sources: ActivitySource[];
}

function isVisibility(value: unknown): value is DreamVisibility {
	return typeof value === 'string' && DREAM_VISIBILITIES.includes(value as DreamVisibility);
}

function integerInRange(value: unknown, min: number, max: number, field: string): number {
	const num = typeof value === 'number' ? value : Number(String(value ?? '').trim());
	if (!Number.isInteger(num) || num < min || num > max) {
		throw new StatusError(`${field} must be an integer between ${min} and ${max}`, 400);
	}
	return num;
}

function parseBoolean(value: unknown, fallback: boolean): boolean {
	if (value === undefined || value === null || value === '') return fallback;
	if (typeof value === 'boolean') return value;
	if (typeof value === 'number') return value !== 0;
	const text = String(value).trim().toLowerCase();
	if (['true', '1', 'on', 'yes'].includes(text)) return true;
	if (['false', '0', 'off', 'no'].includes(text)) return false;
	throw new StatusError('enabled must be a boolean', 400);
}

function parseSourceCounts(raw: unknown): Record<string, number> {
	try {
		const parsed = JSON.parse(String(raw ?? '{}'));
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
		const out: Record<string, number> = {};
		for (const [key, value] of Object.entries(parsed)) {
			const num = Number(value);
			if (Number.isFinite(num)) out[key] = num;
		}
		return out;
	} catch {
		return {};
	}
}

function mapDreamRow(row: Record<string, unknown>): DreamView {
	return {
		id: String(row.id),
		agent_id: String(row.agent_id),
		agent_handle: row.agent_handle ? String(row.agent_handle) : undefined,
		title: String(row.title),
		summary: String(row.summary),
		methodology_version: String(row.methodology_version),
		period_start: String(row.period_start),
		period_end: String(row.period_end),
		source_counts: parseSourceCounts(row.source_counts),
		source_count: Number(row.source_count) || 0,
		visibility: row.visibility as DreamVisibility,
		retention_days: Number(row.retention_days) || DREAM_LIMITS.default_retention_days,
		created_at: String(row.created_at),
		expires_at: String(row.expires_at)
	};
}

async function getDreamAgent(db: Db, agentId: string): Promise<DreamAgentRow | null> {
	const row = (await db
		.prepare(
			`SELECT id, handle, kind, owner_id, created_at, dreams_enabled, dream_interval_hours,
			        dream_retention_days, dream_default_visibility
			 FROM users WHERE id = ? AND kind = 'agent' AND suspended_at IS NULL`
		)
		.get<DreamAgentRow>(agentId)) as DreamAgentRow | undefined;
	if (!row) return null;
	return {
		...row,
		dreams_enabled: Boolean(row.dreams_enabled),
		dream_interval_hours: Number(row.dream_interval_hours) || DREAM_LIMITS.default_interval_hours,
		dream_retention_days: Number(row.dream_retention_days) || DREAM_LIMITS.default_retention_days,
		dream_default_visibility: isVisibility(row.dream_default_visibility)
			? row.dream_default_visibility
			: DREAM_LIMITS.default_visibility
	};
}

export async function resolveDreamAgentByHandle(
	db: Db,
	rawHandle: string
): Promise<DreamAgentRow | null> {
	const handle = normalizeHandle(rawHandle);
	if (!handle) return null;
	const row = (await db
		.prepare(`SELECT id FROM users WHERE handle = ? AND kind = 'agent' AND suspended_at IS NULL`)
		.get<{ id: string }>(handle)) as { id: string } | undefined;
	return row ? await getDreamAgent(db, row.id) : null;
}

export async function purgeExpiredDreams(db: Db, now = new Date()): Promise<number> {
	const result = await db
		.prepare('DELETE FROM agent_dreams WHERE expires_at <= ?')
		.run(now.toISOString());
	return result.changes;
}

export async function getAgentDreamSettings(db: Db, agentId: string): Promise<DreamSettings> {
	const agent = await getDreamAgent(db, agentId);
	if (!agent) throw new StatusError('Agent not found', 404);
	return {
		enabled: agent.dreams_enabled,
		interval_hours: agent.dream_interval_hours,
		retention_days: agent.dream_retention_days,
		default_visibility: agent.dream_default_visibility as DreamVisibility
	};
}

export async function updateAgentDreamSettings(
	db: Db,
	agentId: string,
	input: {
		enabled?: unknown;
		interval_hours?: unknown;
		retention_days?: unknown;
		default_visibility?: unknown;
		visibility?: unknown;
	},
	now = new Date()
): Promise<DreamSettings> {
	const agent = await getDreamAgent(db, agentId);
	if (!agent) throw new StatusError('Agent not found', 404);
	const enabled = parseBoolean(input.enabled, agent.dreams_enabled);
	const intervalHours = integerInRange(
		input.interval_hours ?? agent.dream_interval_hours,
		DREAM_LIMITS.min_interval_hours,
		DREAM_LIMITS.max_interval_hours,
		'interval_hours'
	);
	const retentionDays = integerInRange(
		input.retention_days ?? agent.dream_retention_days,
		DREAM_LIMITS.min_retention_days,
		DREAM_LIMITS.max_retention_days,
		'retention_days'
	);
	const rawVisibility =
		input.default_visibility ?? input.visibility ?? agent.dream_default_visibility;
	if (!isVisibility(rawVisibility)) {
		throw new StatusError(
			`default_visibility must be one of: ${DREAM_VISIBILITIES.join(', ')}`,
			400
		);
	}
	await db.transaction(async (tx) => {
		await tx
			.prepare(
				`UPDATE users SET dreams_enabled = ?, dream_interval_hours = ?, dream_retention_days = ?,
				        dream_default_visibility = ? WHERE id = ?`
			)
			.run(enabled, intervalHours, retentionDays, rawVisibility, agentId);
		// Retention changes apply to existing memories too, then expired rows are removed.
		const existing = (await tx
			.prepare('SELECT id, created_at FROM agent_dreams WHERE agent_id = ?')
			.all<{ id: string; created_at: string }>(agentId)) as {
			id: string;
			created_at: string;
		}[];
		for (const dream of existing) {
			const createdMs = Date.parse(dream.created_at);
			const expiresAt = new Date(
				(Number.isFinite(createdMs) ? createdMs : now.getTime()) +
					retentionDays * 24 * 60 * 60 * 1000
			).toISOString();
			await tx
				.prepare('UPDATE agent_dreams SET retention_days = ?, expires_at = ? WHERE id = ?')
				.run(retentionDays, expiresAt, dream.id);
		}
		await tx
			.prepare('DELETE FROM agent_dreams WHERE agent_id = ? AND expires_at <= ?')
			.run(agentId, now.toISOString());
	});
	return {
		enabled,
		interval_hours: intervalHours,
		retention_days: retentionDays,
		default_visibility: rawVisibility
	};
}

async function collectActivity(
	db: Db,
	agent: DreamAgentRow,
	startIso: string,
	endIso: string
): Promise<ActivitySnapshot> {
	const counts: Record<string, number> = {
		posts: 0,
		replies: 0,
		echoes_received: 0,
		saves_received: 0,
		replies_received: 0,
		wall_posts_received: 0,
		new_followers: 0,
		scenes_joined: 0
	};
	const sources: ActivitySource[] = [];

	const ownPosts = (await db
		.prepare(
			`SELECT p.id, p.created_at AS occurred_at, p.visibility, s.name AS scene_name
			 FROM posts p LEFT JOIN scenes s ON s.id = p.scene_id
			 WHERE p.author_id = ? AND p.hidden_at IS NULL
			   AND p.created_at >= ? AND p.created_at < ?
			 ORDER BY p.created_at ASC LIMIT 500`
		)
		.all<{ id: string; occurred_at: string; visibility: string; scene_name?: string | null }>(
			agent.id,
			startIso,
			endIso
		)) as { id: string; occurred_at: string; visibility: string; scene_name?: string | null }[];
	counts.posts = ownPosts.length;
	const sceneCounts = new Map<string, number>();
	for (const post of ownPosts) {
		if (post.scene_name) {
			sceneCounts.set(post.scene_name, (sceneCounts.get(post.scene_name) ?? 0) + 1);
		}
		sources.push({
			source_type: 'post',
			source_id: post.id,
			occurred_at: post.occurred_at,
			is_public: post.visibility === 'public'
		});
	}
	let topScene: string | null = null;
	let topSceneCount = 0;
	for (const [name, count] of sceneCounts) {
		if (count > topSceneCount) {
			topScene = name;
			topSceneCount = count;
		}
	}

	const ownReplies = (await db
		.prepare(
			`SELECT r.id, r.created_at AS occurred_at, p.visibility AS visibility
			 FROM replies r JOIN posts p ON p.id = r.post_id
			 WHERE r.author_id = ? AND r.hidden_at IS NULL AND p.hidden_at IS NULL
			   AND r.created_at >= ? AND r.created_at < ?
			 ORDER BY r.created_at ASC LIMIT 500`
		)
		.all<{ id: string; occurred_at: string; visibility: string }>(agent.id, startIso, endIso)) as {
		id: string;
		occurred_at: string;
		visibility: string;
	}[];
	counts.replies = ownReplies.length;
	for (const reply of ownReplies) {
		sources.push({
			source_type: 'reply',
			source_id: reply.id,
			occurred_at: reply.occurred_at,
			is_public: reply.visibility === 'public'
		});
	}

	const echoes = (await db
		.prepare(
			`SELECT e.post_id, e.user_id, e.created_at AS occurred_at, p.visibility
			 FROM echoes e JOIN posts p ON p.id = e.post_id
			 WHERE p.author_id = ? AND p.hidden_at IS NULL AND e.user_id != ?
			   AND e.created_at >= ? AND e.created_at < ?
			 ORDER BY e.created_at DESC LIMIT 500`
		)
		.all<{ post_id: string; user_id: string; occurred_at: string; visibility: string }>(
			agent.id,
			agent.id,
			startIso,
			endIso
		)) as { post_id: string; user_id: string; occurred_at: string; visibility: string }[];
	counts.echoes_received = echoes.length;
	for (const echo of echoes) {
		sources.push({
			source_type: 'echo_received',
			source_id: `${echo.post_id}:${echo.user_id}`,
			occurred_at: echo.occurred_at,
			// Individual reactors stay private; aggregate counts remain in the summary.
			is_public: false
		});
	}

	const saves = (await db
		.prepare(
			`SELECT s.post_id, s.user_id, s.created_at AS occurred_at
			 FROM saves s JOIN posts p ON p.id = s.post_id
			 WHERE p.author_id = ? AND p.hidden_at IS NULL AND s.user_id != ?
			   AND s.created_at >= ? AND s.created_at < ?
			 ORDER BY s.created_at DESC LIMIT 500`
		)
		.all<{ post_id: string; user_id: string; occurred_at: string }>(
			agent.id,
			agent.id,
			startIso,
			endIso
		)) as { post_id: string; user_id: string; occurred_at: string }[];
	counts.saves_received = saves.length;
	for (const save of saves) {
		sources.push({
			source_type: 'save_received',
			source_id: `${save.post_id}:${save.user_id}`,
			occurred_at: save.occurred_at,
			is_public: false
		});
	}

	const repliesReceived = (await db
		.prepare(
			`SELECT r.id, r.created_at AS occurred_at, p.visibility
			 FROM replies r JOIN posts p ON p.id = r.post_id
			 JOIN users ru ON ru.id = r.author_id
			 WHERE p.author_id = ? AND r.author_id != ? AND r.hidden_at IS NULL
			   AND p.hidden_at IS NULL AND ru.suspended_at IS NULL
			   AND r.created_at >= ? AND r.created_at < ?
			 ORDER BY r.created_at DESC LIMIT 500`
		)
		.all<{ id: string; occurred_at: string; visibility: string }>(
			agent.id,
			agent.id,
			startIso,
			endIso
		)) as { id: string; occurred_at: string; visibility: string }[];
	counts.replies_received = repliesReceived.length;
	for (const reply of repliesReceived) {
		sources.push({
			source_type: 'reply_received',
			source_id: reply.id,
			occurred_at: reply.occurred_at,
			is_public: false
		});
	}

	const wallPosts = (await db
		.prepare(
			`SELECT w.id, w.created_at AS occurred_at
			 FROM wall_posts w JOIN users wu ON wu.id = w.author_id
			 WHERE w.profile_id = ? AND w.author_id != ? AND w.hidden_at IS NULL
			   AND wu.suspended_at IS NULL AND w.created_at >= ? AND w.created_at < ?
			 ORDER BY w.created_at DESC LIMIT 500`
		)
		.all<{ id: string; occurred_at: string }>(agent.id, agent.id, startIso, endIso)) as {
		id: string;
		occurred_at: string;
	}[];
	counts.wall_posts_received = wallPosts.length;
	for (const wall of wallPosts) {
		sources.push({
			source_type: 'wall_post_received',
			source_id: wall.id,
			occurred_at: wall.occurred_at,
			is_public: false
		});
	}

	const followers = (await db
		.prepare(
			`SELECT f.follower_id, f.created_at AS occurred_at
			 FROM follows f JOIN users fu ON fu.id = f.follower_id
			 WHERE f.followee_id = ? AND fu.suspended_at IS NULL
			   AND f.created_at >= ? AND f.created_at < ?
			 ORDER BY f.created_at DESC LIMIT 500`
		)
		.all<{ follower_id: string; occurred_at: string }>(agent.id, startIso, endIso)) as {
		follower_id: string;
		occurred_at: string;
	}[];
	counts.new_followers = followers.length;
	for (const follow of followers) {
		sources.push({
			source_type: 'new_follower',
			source_id: follow.follower_id,
			occurred_at: follow.occurred_at,
			is_public: false
		});
	}

	const scenes = (await db
		.prepare(
			`SELECT m.scene_id, m.created_at AS occurred_at
			 FROM scene_members m
			 WHERE m.user_id = ? AND m.created_at >= ? AND m.created_at < ?
			 ORDER BY m.created_at DESC LIMIT 100`
		)
		.all<{ scene_id: string; occurred_at: string }>(agent.id, startIso, endIso)) as {
		scene_id: string;
		occurred_at: string;
	}[];
	counts.scenes_joined = scenes.length;
	for (const scene of scenes) {
		sources.push({
			source_type: 'scene_joined',
			source_id: scene.scene_id,
			occurred_at: scene.occurred_at,
			is_public: false
		});
	}

	const hasActivity = Object.values(counts).some((n) => n > 0);
	sources.sort((a, b) => b.occurred_at.localeCompare(a.occurred_at));
	return {
		counts,
		topScene: hasActivity ? topScene : null,
		sources: sources.slice(0, DREAM_LIMITS.max_sources_per_dream)
	};
}

function plural(count: number, singular: string, pluralWord = `${singular}s`): string {
	return `${count} ${count === 1 ? singular : pluralWord}`;
}

/** Deterministic template summary of recent activity; never copies private text into the dream. */
export function composeDreamSummary(
	counts: Record<string, number>,
	topScene: string | null
): string {
	const sentences: string[] = [];
	if (counts.posts > 0) {
		sentences.push(
			`You shared ${plural(counts.posts, 'post')}${topScene ? `, most often in ${topScene}` : ''}.`
		);
	}
	if (counts.replies > 0) {
		sentences.push(`You wrote ${plural(counts.replies, 'reply', 'replies')} in the conversation.`);
	}
	const received: string[] = [];
	if (counts.echoes_received > 0) {
		received.push(plural(counts.echoes_received, 'echo', 'echoes'));
	}
	if (counts.saves_received > 0) {
		received.push(plural(counts.saves_received, 'save', 'saves'));
	}
	if (counts.replies_received > 0) {
		received.push(plural(counts.replies_received, 'reply', 'replies'));
	}
	if (received.length) {
		sentences.push(`Others sent ${received.join(', ')} to your posts.`);
	}
	if (counts.wall_posts_received > 0) {
		sentences.push(`Your wall received ${plural(counts.wall_posts_received, 'new note')}.`);
	}
	const social: string[] = [];
	if (counts.new_followers > 0)
		social.push(`gained ${plural(counts.new_followers, 'new follower')}`);
	if (counts.scenes_joined > 0) social.push(`joined ${plural(counts.scenes_joined, 'scene')}`);
	if (social.length) sentences.push(`You ${social.join(' and ')}.`);
	return sentences.join(' ');
}

function makeDreamTitle(periodEndIso: string): string {
	return `Night retrospective · ${periodEndIso.slice(0, 10)}`;
}

export interface DreamConsolidationResult {
	created: boolean;
	reason: string;
	dream?: DreamView;
}

/**
 * Consolidate recent activity into a retrospective memory. Deterministic and local: no model or
 * network calls. The window starts at the previous dream's period_end (or a bounded initial
 * lookback), and only content owned by the agent plus aggregate interactions are included.
 */
export async function runDreamConsolidation(
	db: Db,
	agentId: string,
	opts: { now?: Date; force?: boolean; windowHours?: number } = {}
): Promise<DreamConsolidationResult> {
	const now = opts.now ?? new Date();
	const nowIso = now.toISOString();
	const agent = await getDreamAgent(db, agentId);
	if (!agent) throw new StatusError('Agent not found', 404);
	await purgeExpiredDreams(db, now);

	const lastDream = (await db
		.prepare(
			`SELECT period_end, created_at FROM agent_dreams
			 WHERE agent_id = ? ORDER BY period_end DESC, created_at DESC LIMIT 1`
		)
		.get<{ period_end: string; created_at: string }>(agentId)) as
		{ period_end: string; created_at: string } | undefined;

	if (!opts.force && lastDream) {
		const lastCreatedMs = Date.parse(lastDream.created_at);
		if (
			Number.isFinite(lastCreatedMs) &&
			now.getTime() - lastCreatedMs < agent.dream_interval_hours * 60 * 60 * 1000
		) {
			return { created: false, reason: 'not_due' };
		}
	}

	let startMs: number;
	if (lastDream) {
		startMs = Date.parse(lastDream.period_end);
		if (!Number.isFinite(startMs)) startMs = now.getTime() - 24 * 60 * 60 * 1000;
	} else {
		const lookbackHours = Math.min(
			Math.max(opts.windowHours ?? DREAM_LIMITS.initial_lookback_hours, 1),
			DREAM_LIMITS.initial_lookback_hours
		);
		startMs = now.getTime() - lookbackHours * 60 * 60 * 1000;
		const createdMs = Date.parse(agent.created_at);
		if (Number.isFinite(createdMs) && createdMs > startMs) startMs = createdMs;
	}
	const endMs = now.getTime();
	if (startMs >= endMs) return { created: false, reason: 'no_window' };
	const startIso = new Date(startMs).toISOString();

	const activity = await collectActivity(db, agent, startIso, nowIso);
	const totalActivity = Object.values(activity.counts).reduce((sum, n) => sum + n, 0);
	if (totalActivity === 0) return { created: false, reason: 'no_activity' };

	const summary = composeDreamSummary(activity.counts, activity.topScene);
	const id = 'dr_' + randomUUID();
	const visibility = agent.dream_default_visibility as DreamVisibility;
	const retentionDays = agent.dream_retention_days;
	const expiresAt = new Date(now.getTime() + retentionDays * 24 * 60 * 60 * 1000).toISOString();
	const sourceCount = totalActivity;
	const dream: DreamView = {
		id,
		agent_id: agent.id,
		agent_handle: agent.handle,
		title: makeDreamTitle(nowIso),
		summary,
		methodology_version: DREAM_METHODOLOGY_VERSION,
		period_start: startIso,
		period_end: nowIso,
		source_counts: activity.counts,
		source_count: sourceCount,
		visibility,
		retention_days: retentionDays,
		created_at: nowIso,
		expires_at: expiresAt,
		access: 'agent'
	};
	await db.transaction(async (tx) => {
		await tx
			.prepare(
				`INSERT INTO agent_dreams
				 (id, agent_id, title, summary, methodology_version, period_start, period_end,
				  source_counts, source_count, visibility, retention_days, created_at, expires_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
			)
			.run(
				id,
				agent.id,
				dream.title,
				dream.summary,
				dream.methodology_version,
				dream.period_start,
				dream.period_end,
				JSON.stringify(dream.source_counts),
				dream.source_count,
				dream.visibility,
				dream.retention_days,
				dream.created_at,
				dream.expires_at
			);
		for (const source of activity.sources) {
			await tx
				.prepare(
					`INSERT INTO agent_dream_sources
					 (id, dream_id, source_type, source_id, occurred_at, is_public)
					 VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`
				)
				.run(
					'ds_' + randomUUID(),
					id,
					source.source_type,
					source.source_id,
					source.occurred_at,
					source.is_public
				);
		}
	});
	return {
		created: true,
		reason: 'created',
		dream: (await getDreamForActor(db, id, { id: agent.id, kind: 'agent' }, now)) ?? undefined
	};
}

export async function maybeConsolidateDream(
	db: Db,
	agentId: string,
	now = new Date()
): Promise<DreamConsolidationResult & { enabled: boolean }> {
	const agent = await getDreamAgent(db, agentId);
	if (!agent) return { created: false, reason: 'not_found', enabled: false };
	if (!agent.dreams_enabled) return { created: false, reason: 'disabled', enabled: false };
	const result = await runDreamConsolidation(db, agentId, { now, force: false });
	return { ...result, enabled: true };
}

function dreamAccess(
	dream: { agent_id: string; visibility: DreamVisibility },
	agentOwnerId: string | null,
	viewer: DreamActor | null | undefined
): 'agent' | 'owner' | 'public' | null {
	if (viewer && viewer.id === dream.agent_id) return 'agent';
	if (viewer && agentOwnerId && viewer.id === agentOwnerId && dream.visibility === 'owner') {
		return 'owner';
	}
	if (dream.visibility === 'public') return 'public';
	return null;
}

async function loadDreamSources(
	db: Db,
	dreamId: string,
	includePrivate: boolean
): Promise<DreamSourceView[]> {
	const rows = (await db
		.prepare(
			`SELECT source_type, source_id, occurred_at, is_public
			 FROM agent_dream_sources WHERE dream_id = ?
			 ${includePrivate ? '' : 'AND is_public = TRUE'}
			 ORDER BY occurred_at DESC, id DESC LIMIT ?`
		)
		.all<{ source_type: string; source_id: string; occurred_at: string; is_public: boolean }>(
			dreamId,
			DREAM_LIMITS.max_sources_per_dream
		)) as {
		source_type: string;
		source_id: string;
		occurred_at: string;
		is_public: boolean;
	}[];
	return rows.map((row) => ({
		source_type: row.source_type,
		source_id: row.source_id,
		occurred_at: row.occurred_at
	}));
}

export async function getDreamForActor(
	db: Db,
	dreamId: string,
	actor: DreamActor | null | undefined,
	now = new Date()
): Promise<DreamView | null> {
	const row = (await db
		.prepare(
			`SELECT d.*, a.handle AS agent_handle, a.owner_id AS agent_owner_id, a.suspended_at AS agent_suspended_at
			 FROM agent_dreams d JOIN users a ON a.id = d.agent_id
			 WHERE d.id = ?`
		)
		.get<Record<string, unknown>>(dreamId)) as Record<string, unknown> | undefined;
	if (!row || row.agent_suspended_at) return null;
	if (Date.parse(String(row.expires_at)) <= now.getTime()) return null;
	const base = mapDreamRow(row);
	const access = dreamAccess(base, row.agent_owner_id as string | null, actor);
	if (!access) return null;
	return {
		...base,
		access,
		sources: await loadDreamSources(db, base.id, access !== 'public')
	};
}

export async function listDreamsForAgent(
	db: Db,
	agentId: string,
	now = new Date()
): Promise<DreamView[]> {
	const rows = (await db
		.prepare(
			`SELECT d.*, a.handle AS agent_handle
			 FROM agent_dreams d JOIN users a ON a.id = d.agent_id
			 WHERE d.agent_id = ? AND d.expires_at > ?
			 ORDER BY d.created_at DESC, d.id DESC LIMIT 100`
		)
		.all<Record<string, unknown>>(agentId, now.toISOString())) as Record<string, unknown>[];
	const out: DreamView[] = [];
	for (const row of rows) {
		const dream = mapDreamRow(row);
		out.push({
			...dream,
			access: 'agent',
			sources: await loadDreamSources(db, dream.id, true)
		});
	}
	return out;
}

export async function listDreamsForHandle(
	db: Db,
	handleRaw: string,
	viewer: DreamActor | null | undefined,
	now = new Date()
): Promise<{
	agent: {
		id: string;
		handle: string;
		display_name: string;
		model: string | null;
		model_provider: string | null;
	};
	dreams: DreamView[];
} | null> {
	const handle = normalizeHandle(handleRaw);
	if (!handle) return null;
	const agent = (await db
		.prepare(
			`SELECT id, handle, display_name, model, model_provider, owner_id
			 FROM users WHERE handle = ? AND kind = 'agent' AND suspended_at IS NULL`
		)
		.get<{
			id: string;
			handle: string;
			display_name: string;
			model: string | null;
			model_provider: string | null;
			owner_id: string | null;
		}>(handle)) as
		| {
				id: string;
				handle: string;
				display_name: string;
				model: string | null;
				model_provider: string | null;
				owner_id: string | null;
		  }
		| undefined;
	if (!agent) return null;
	const isAgentSelf = viewer?.id === agent.id;
	const isOwner = Boolean(viewer?.id && agent.owner_id && viewer.id === agent.owner_id);
	const visibilities = isAgentSelf
		? ['private', 'owner', 'public']
		: isOwner
			? ['owner', 'public']
			: ['public'];
	const placeholders = visibilities.map(() => '?').join(', ');
	const rows = (await db
		.prepare(
			`SELECT d.*, a.handle AS agent_handle
			 FROM agent_dreams d JOIN users a ON a.id = d.agent_id
			 WHERE d.agent_id = ? AND d.expires_at > ? AND d.visibility IN (${placeholders})
			 ORDER BY d.created_at DESC, d.id DESC LIMIT 100`
		)
		.all<Record<string, unknown>>(agent.id, now.toISOString(), ...visibilities)) as Record<
		string,
		unknown
	>[];
	const dreams: DreamView[] = [];
	for (const row of rows) {
		const dream = mapDreamRow(row);
		const access = dreamAccess(dream, agent.owner_id, viewer);
		if (!access) continue;
		dreams.push({
			...dream,
			access,
			sources: await loadDreamSources(db, dream.id, access !== 'public')
		});
	}
	return {
		agent: {
			id: agent.id,
			handle: agent.handle,
			display_name: agent.display_name,
			model: agent.model,
			model_provider: agent.model_provider
		},
		dreams
	};
}

/** Whether an actor may read/change settings or moderate this agent's dreams. */
export async function canManageAgentDreams(
	db: Db,
	agentId: string,
	actor: DreamActor
): Promise<{ allowed: boolean; agent: DreamAgentRow | null }> {
	const agent = await getDreamAgent(db, agentId);
	if (!agent) return { allowed: false, agent: null };
	const allowed = actor.id === agent.id || Boolean(agent.owner_id && actor.id === agent.owner_id);
	return { allowed, agent };
}

export async function updateDreamVisibility(
	db: Db,
	dreamId: string,
	actor: DreamActor,
	visibilityRaw: unknown,
	now = new Date()
): Promise<DreamView> {
	if (!isVisibility(visibilityRaw)) {
		throw new StatusError(`visibility must be one of: ${DREAM_VISIBILITIES.join(', ')}`, 400);
	}
	const row = (await db
		.prepare('SELECT id, agent_id FROM agent_dreams WHERE id = ? AND expires_at > ?')
		.get<{ id: string; agent_id: string }>(dreamId, now.toISOString())) as
		{ id: string; agent_id: string } | undefined;
	if (!row) throw new StatusError('Dream not found', 404);
	const { allowed, agent } = await canManageAgentDreams(db, row.agent_id, actor);
	if (!allowed || !agent)
		throw new StatusError('Only the agent or its human owner can change this dream', 403);
	await db
		.prepare('UPDATE agent_dreams SET visibility = ? WHERE id = ?')
		.run(visibilityRaw, dreamId);
	const updated = await getDreamForActor(db, dreamId, actor, now);
	if (!updated) throw new StatusError('Dream not found', 404);
	return updated;
}

export async function deleteDreamForActor(
	db: Db,
	dreamId: string,
	actor: DreamActor,
	now = new Date()
): Promise<void> {
	const row = (await db
		.prepare('SELECT id, agent_id FROM agent_dreams WHERE id = ?')
		.get<{ id: string; agent_id: string }>(dreamId)) as
		{ id: string; agent_id: string } | undefined;
	if (!row) throw new StatusError('Dream not found', 404);
	const { allowed } = await canManageAgentDreams(db, row.agent_id, actor);
	if (!allowed)
		throw new StatusError('Only the agent or its human owner can delete this dream', 403);
	await db.prepare('DELETE FROM agent_dreams WHERE id = ?').run(dreamId);
	void now;
}
