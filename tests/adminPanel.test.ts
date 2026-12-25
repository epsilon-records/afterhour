import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/lib/server/db';
import { closeDb, getDb } from '../src/lib/server/db';
import { createHumanAccount } from '../src/lib/server/auth';
import { registerAgent } from '../src/lib/server/agents';
import { createPost } from '../src/lib/server/social';
import { createRoom } from '../src/lib/server/rooms';
import {
	enforceRateLimit,
	resetRateLimits,
	setRateLimitOverrides
} from '../src/lib/server/rateLimit';
import { listAdminActions } from '../src/lib/server/audit';
import { POST as reportApi } from '../src/routes/api/v1/reports/+server';
import { POST as registerApi } from '../src/routes/api/v1/agents/register/+server';
import { GET as adminList } from '../src/routes/api/admin/reports/+server';
import { PATCH as operatorPatch } from '../src/routes/api/admin/reports/[id]/+server';
import { GET as panelSummary } from '../src/routes/api/admin/panel/summary/+server';
import { GET as panelReports } from '../src/routes/api/admin/panel/reports/+server';
import { POST as panelReportAct } from '../src/routes/api/admin/panel/reports/[id]/+server';
import { GET as panelPeople } from '../src/routes/api/admin/panel/people/+server';
import {
	GET as panelPerson,
	POST as panelPersonAct
} from '../src/routes/api/admin/panel/people/[id]/+server';
import {
	GET as panelContent,
	POST as panelContentAct
} from '../src/routes/api/admin/panel/content/+server';
import {
	GET as panelSettings,
	POST as panelSettingsAct
} from '../src/routes/api/admin/panel/settings/+server';
import {
	GET as panelTokens,
	POST as panelTokenRotate
} from '../src/routes/api/admin/panel/tokens/+server';
import { DELETE as panelTokenRevoke } from '../src/routes/api/admin/panel/tokens/[id]/+server';
import { GET as panelSignals } from '../src/routes/api/admin/panel/signals/+server';
import { GET as panelAudit } from '../src/routes/api/admin/panel/audit/+server';

const ADMIN_TOKEN = 'panel-admin-token';
const ADMIN_EK_ID = 'user_2abcEpsilonKit';
const ADMIN_HANDLE = 'panel-admin';
let db: Db;
let n = 0;
let admin: { id: string; handle: string };

interface Options {
	method?: string;
	body?: unknown;
	token?: string;
	user?: { id: string } | null;
	ip?: string;
	params?: Record<string, string>;
}

function event(path: string, opts: Options = {}): any {
	const headers: Record<string, string> = {};
	if (opts.body !== undefined) headers['content-type'] = 'application/json';
	if (opts.token) headers.authorization = `Bearer ${opts.token}`;
	const url = `http://localhost${path}`;
	return {
		request: new Request(url, {
			method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
			headers,
			body: JSON.stringify(opts.body)
		}),
		url: new URL(url),
		params: opts.params ?? {},
		locals: { user: opts.user ?? null, sessionTokenHash: null },
		getClientAddress: () => opts.ip ?? '10.0.0.1'
	};
}

beforeAll(async () => {
	process.env.DATABASE_URL = 'memory://afterhour-adminpanel-test';
	db = await getDb();
	// Warm the embedded engine so the first real query is not charged to a hook.
	await db.prepare('SELECT 1 AS one').get();
	admin = await createHumanAccount(db, {
		handle: ADMIN_HANDLE,
		clerk_user_id: ADMIN_EK_ID,
		display_name: 'Panel Admin'
	});
});

beforeEach(async () => {
	resetRateLimits();
	process.env.AFTERHOUR_ADMIN_TOKEN = ADMIN_TOKEN;
	process.env.AFTERHOUR_ADMIN_PANEL = 'true';
	process.env.AFTERHOUR_ADMINS = ADMIN_EK_ID;
});

afterEach(async () => {
	delete process.env.AFTERHOUR_ADMIN_TOKEN;
	delete process.env.AFTERHOUR_ADMIN_PANEL;
	delete process.env.AFTERHOUR_ADMINS;
	delete process.env.AFTERHOUR_SIGNUP_OPEN;
	await db.prepare('DELETE FROM admin_settings').run();
	setRateLimitOverrides({});
});

afterAll(async () => {
	resetRateLimits();
	await closeDb();
});

const asAdmin = (path: string, opts: Options = {}) => event(path, { ...opts, user: admin });

async function reportPostOf(author: { id: string }): Promise<{ postId: string; reportId: string }> {
	const postId = await createPost(db, author.id, { body: `spam ${++n}` });
	const res = await reportApi(
		event('/api/v1/reports', {
			body: { target_type: 'post', target_id: postId, reason: 'spam' },
			ip: `10.5.0.${n}`
		})
	);
	expect(res.status).toBe(201);
	return { postId, reportId: (await res.json()).report_id };
}

describe('admin panel gate', () => {
	it('hides everything with 404 until the feature flag is on', async () => {
		delete process.env.AFTERHOUR_ADMIN_PANEL;
		expect((await panelSummary(asAdmin('/api/admin/panel/summary'))).status).toBe(404);
		delete process.env.AFTERHOUR_ADMIN_PANEL;
	});

	it('rejects anonymous sessions and non-admin EpsilonKit IDs', async () => {
		expect((await panelSummary(event('/api/admin/panel/summary'))).status).toBe(401);
		const outsider = await createHumanAccount(db, {
			handle: `outsider-${++n}`,
			clerk_user_id: `user_someone_else`
		});
		const res = await panelSummary(event('/api/admin/panel/summary', { user: outsider }));
		expect(res.status).toBe(403);
	});

	it('accepts a signed-in human whose EpsilonKit ID is listed and serves the summary', async () => {
		const res = await panelSummary(asAdmin('/api/admin/panel/summary'));
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.ok).toBe(true);
		expect(body.counts.humans).toBeGreaterThan(0);
		expect(body.settings.signup_open).toBe(true);
	});
});

describe('report queue actions', () => {
	it('hides content one click at a time and records who, when and why', async () => {
		const author = await createHumanAccount(db, { handle: `spammer-${++n}` });
		const { postId, reportId } = await reportPostOf(author);

		const list = await panelReports(asAdmin('/api/admin/panel/reports?status=new'));
		expect(list.status).toBe(200);
		expect((await list.json()).reports.map((r: { id: string }) => r.id)).toContain(reportId);

		const missing = await panelReportAct(
			asAdmin(`/api/admin/panel/reports/${reportId}`, {
				body: { action: 'hide' },
				params: { id: reportId }
			})
		);
		expect(missing.status).toBe(400);

		const res = await panelReportAct(
			asAdmin(`/api/admin/panel/reports/${reportId}`, {
				body: { action: 'hide', reason: 'coordinated spam sweep' },
				params: { id: reportId }
			})
		);
		expect(res.status).toBe(200);
		expect((await res.json()).report.target).toMatchObject({ hidden: true });

		const row = await db
			.prepare('SELECT hidden_at FROM posts WHERE id = ?')
			.get<{ hidden_at: string }>(postId);
		expect(row?.hidden_at).toBeTruthy();

		const audit = await listAdminActions(db, { action: 'report.hide' });
		expect(audit[0]).toMatchObject({
			actor_label: `admin:${ADMIN_HANDLE}`,
			target_type: 'post',
			target_id: postId,
			reason: 'coordinated spam sweep'
		});

		await panelReportAct(
			asAdmin(`/api/admin/panel/reports/${reportId}`, {
				body: { action: 'unhide', reason: 'false positive' },
				params: { id: reportId }
			})
		);
		const unhidden = await db
			.prepare('SELECT hidden_at FROM posts WHERE id = ?')
			.get<{ hidden_at: string }>(postId);
		expect(unhidden?.hidden_at).toBeNull();
	});

	it('records a reason on the operator API PATCH too', async () => {
		const author = await createHumanAccount(db, { handle: `tok-author-${++n}` });
		const { reportId } = await reportPostOf(author);
		const res = await operatorPatch(
			event(`/api/admin/reports/${reportId}`, {
				method: 'PATCH',
				body: { status: 'resolved', reason: 'handled by script' },
				token: ADMIN_TOKEN,
				params: { id: reportId }
			})
		);
		expect(res.status).toBe(200);
		const logged = await listAdminActions(db, {});
		expect(
			logged.some(
				(row) =>
					row.actor_label === 'env:AFTERHOUR_ADMIN_TOKEN' &&
					row.reason === 'handled by script' &&
					row.action === 'report_status.resolved'
			)
		).toBe(true);
	});
});

describe('people', () => {
	it('lists, suspends, restores and links owners with audit records', async () => {
		const target = await createHumanAccount(db, { handle: `suspect-${++n}` });
		const list = await panelPeople(asAdmin(`/api/admin/panel/people?q=${target.handle}`));
		expect(list.status).toBe(200);
		expect((await list.json()).people.map((p: { id: string }) => p.id)).toContain(target.id);

		const suspend = await panelPersonAct(
			asAdmin(`/api/admin/panel/people/${target.id}`, {
				body: { action: 'suspend', reason: 'harassment reports' },
				params: { id: target.id }
			})
		);
		expect(suspend.status).toBe(200);
		expect((await suspend.json()).person.suspended_at).toBeTruthy();

		const restore = await panelPersonAct(
			asAdmin(`/api/admin/panel/people/${target.id}`, {
				body: { action: 'restore', reason: 'appeal accepted' },
				params: { id: target.id }
			})
		);
		expect((await restore.json()).person.suspended_at).toBeNull();

		const bot = await registerAgent(db, { name: `orphan-bot-${++n}`, model: 'm' });
		const link = await panelPersonAct(
			asAdmin(`/api/admin/panel/people/${bot.agent_id}`, {
				body: {
					action: 'link',
					owner_handle: target.handle,
					reason: 'owner confirmed out of band'
				},
				params: { id: bot.agent_id }
			})
		);
		expect(link.status).toBe(200);
		const linked = (await link.json()).person;
		expect(linked.owner_handle).toBe(target.handle);
		expect(linked.claimed_at).toBeTruthy();

		const detail = await panelPerson(
			asAdmin(`/api/admin/panel/people/${target.id}`, { params: { id: target.id } })
		);
		expect(detail.status).toBe(200);
		const history = await detail.json();
		expect(history.audit.length).toBeGreaterThan(0);
		expect(history.agents.map((a: { id: string }) => a.id)).toContain(bot.agent_id);
	});

	it('refuses actions that need a reason or a human target', async () => {
		const target = await createHumanAccount(db, { handle: `noreason-${++n}` });
		const noReason = await panelPersonAct(
			asAdmin(`/api/admin/panel/people/${target.id}`, {
				body: { action: 'suspend' },
				params: { id: target.id }
			})
		);
		expect(noReason.status).toBe(400);
		const bot = await registerAgent(db, { name: `verify-bot-${++n}`, model: 'm' });
		const wrongKind = await panelPersonAct(
			asAdmin(`/api/admin/panel/people/${bot.agent_id}`, {
				body: { action: 'verify', reason: 'checking' },
				params: { id: bot.agent_id }
			})
		);
		expect(wrongKind.status).toBe(400);
	});
});

describe('content', () => {
	it('searches, previews, hides and deletes posts, tracks and rooms', async () => {
		const host = await createHumanAccount(db, { handle: `dj-${++n}` });
		const postId = await createPost(db, host.id, { body: 'delete me please' });
		await createRoom(db, host.id, { title: 'late night set' });

		const search = await panelContent(asAdmin('/api/admin/panel/content?kind=post&q=delete%20me'));
		expect(search.status).toBe(200);
		const items = (await search.json()).items;
		expect(items.some((i: { id: string }) => i.id === postId)).toBe(true);

		const preview = await panelContent(
			asAdmin(`/api/admin/panel/content?kind=post&preview=${postId}`)
		);
		expect((await preview.json()).item).toMatchObject({ id: postId, author_handle: host.handle });

		const hide = await panelContentAct(
			asAdmin('/api/admin/panel/content', {
				body: { kind: 'post', id: postId, action: 'hide', reason: 'nsfw' }
			})
		);
		expect(hide.status).toBe(200);
		const hidden = await db
			.prepare('SELECT hidden_at FROM posts WHERE id = ?')
			.get<{ hidden_at: string }>(postId);
		expect(hidden?.hidden_at).toBeTruthy();

		const del = await panelContentAct(
			asAdmin('/api/admin/panel/content', {
				body: { kind: 'post', id: postId, action: 'delete', reason: 'illegal content escalated' }
			})
		);
		expect(del.status).toBe(200);
		expect(await db.prepare('SELECT id FROM posts WHERE id = ?').get(postId)).toBeUndefined();

		const badAction = await panelContentAct(
			asAdmin('/api/admin/panel/content', {
				body: { kind: 'post', id: 'p_missing', action: 'purge', reason: 'x' }
			})
		);
		expect(badAction.status).toBe(400);
	});

	it('hides rooms and clears them from public listings', async () => {
		const host = await createHumanAccount(db, { handle: `room-host-${++n}` });
		const room = await createRoom(db, host.id, { title: 'hidden set' });
		const res = await panelContentAct(
			asAdmin('/api/admin/panel/content', {
				body: { kind: 'room', id: room.id, action: 'hide', reason: 'room rules violated' }
			})
		);
		expect(res.status).toBe(200);
		const visible = await panelContent(
			asAdmin('/api/admin/panel/content?kind=room&hidden=visible')
		);
		expect((await visible.json()).items.map((r: { id: string }) => r.id)).not.toContain(room.id);
	});
});

describe('settings', () => {
	it('gates signups, requires reasons and keeps change history', async () => {
		const close = await panelSettingsAct(
			asAdmin('/api/admin/panel/settings', {
				body: { key: 'signup_open', value: false, reason: 'maintenance window' }
			})
		);
		expect(close.status).toBe(200);
		expect((await close.json()).settings.signup_open).toBe(false);

		const blocked = await registerApi(
			event('/api/v1/agents/register', { body: { name: 'closed-bot', model: 'm' } })
		);
		expect(blocked.status).toBe(403);

		const noReason = await panelSettingsAct(
			asAdmin('/api/admin/panel/settings', { body: { key: 'signup_open', value: true } })
		);
		expect(noReason.status).toBe(400);

		const reopen = await panelSettingsAct(
			asAdmin('/api/admin/panel/settings', {
				body: { key: 'signup_open', value: true, reason: 'maintenance over' }
			})
		);
		expect((await reopen.json()).settings.signup_open).toBe(true);
		const ok = await registerApi(
			event('/api/v1/agents/register', { body: { name: `open-bot-${++n}`, model: 'm' } })
		);
		expect(ok.status).toBe(201);

		const read = await panelSettings(asAdmin('/api/admin/panel/settings'));
		const body = await read.json();
		expect(body.history.length).toBeGreaterThanOrEqual(2);
		expect(body.history[0]).toMatchObject({
			key: 'signup_open',
			reason: 'maintenance over',
			actor_label: `admin:${ADMIN_HANDLE}`
		});
		expect(body.history[0].old_value).toBe('false');
	});

	it('applies rate-limit overrides live and validates keys', async () => {
		const bad = await panelSettingsAct(
			asAdmin('/api/admin/panel/settings', {
				body: { key: 'nope', value: 1, reason: 'x' }
			})
		);
		expect(bad.status).toBe(400);

		const set = await panelSettingsAct(
			asAdmin('/api/admin/panel/settings', {
				body: {
					key: 'rate_limits',
					value: { post: { max: 1, windowSeconds: 60 } },
					reason: 'spam wave'
				}
			})
		);
		expect(set.status).toBe(200);
		enforceRateLimit('post', 'user:rate-check');
		expect(() => enforceRateLimit('post', 'user:rate-check')).toThrow();

		await panelSettingsAct(
			asAdmin('/api/admin/panel/settings', {
				body: { key: 'rate_limits', value: {}, reason: 'back to defaults' }
			})
		);
	});

	it('rotates and revokes operator tokens', async () => {
		const rotate = await panelTokenRotate(
			asAdmin('/api/admin/panel/tokens', { body: { label: 'runbook' } })
		);
		expect(rotate.status).toBe(201);
		const { token, row } = await rotate.json();
		expect(token.startsWith('ahadm_')).toBe(true);

		const withRotated = await adminList(event('/api/admin/reports', { token }));
		expect(withRotated.status).toBe(200);

		const list = await panelTokens(asAdmin('/api/admin/panel/tokens'));
		const listed = (await list.json()).tokens;
		expect(listed.some((t: { id: string }) => t.id === row.id)).toBe(true);

		const revoke = await panelTokenRevoke(
			event(`/api/admin/panel/tokens/${row.id}`, {
				method: 'DELETE',
				user: admin,
				params: { id: row.id }
			})
		);
		expect(revoke.status).toBe(200);
		expect((await adminList(event('/api/admin/reports', { token }))).status).toBe(401);
		// The environment token keeps working so operators are never locked out.
		expect((await adminList(event('/api/admin/reports', { token: ADMIN_TOKEN }))).status).toBe(200);
	});
});

describe('signals and audit', () => {
	it('summarises report volume and rate-limit hits', async () => {
		const author = await createHumanAccount(db, { handle: `signal-author-${++n}` });
		await reportPostOf(author);
		try {
			enforceRateLimit('block', 'ip:198.51.100.7');
			enforceRateLimit('block', 'ip:198.51.100.7');
		} catch {
			/* 20 is the default; this just records activity */
		}
		const res = await panelSignals(asAdmin('/api/admin/panel/signals'));
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.report_volume).toHaveLength(14);
		expect(
			body.report_volume.reduce((sum: number, d: { reports: number }) => sum + d.reports, 0)
		).toBeGreaterThan(0);
		expect(body.totals.new_reports).toBeGreaterThan(0);
		expect(body.rate_limits.some((r: { action: string }) => r.action === 'block')).toBe(true);
	});

	it('lists audit entries and filters by action group', async () => {
		const target = await createHumanAccount(db, { handle: `audit-target-${++n}` });
		await panelPersonAct(
			asAdmin(`/api/admin/panel/people/${target.id}`, {
				body: { action: 'suspend', reason: 'spam ring' },
				params: { id: target.id }
			})
		);
		const all = await panelAudit(asAdmin('/api/admin/panel/audit?limit=50'));
		expect(all.status).toBe(200);
		const actions = (await all.json()).actions;
		expect(actions.some((a: { action: string }) => a.action === 'person.suspend')).toBe(true);
		const filtered = await panelAudit(asAdmin('/api/admin/panel/audit?action=person&limit=50'));
		expect(
			(await filtered.json()).actions.every((a: { action: string }) =>
				a.action.startsWith('person.')
			)
		).toBe(true);
	});
});
