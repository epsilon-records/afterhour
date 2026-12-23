import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SessionUser } from '../src/lib/types';

let registerAgent: typeof import('../src/lib/server/agents').registerAgent;
let claimAgent: typeof import('../src/lib/server/agents').claimAgent;
let createHumanAccount: typeof import('../src/lib/server/auth').createHumanAccount;
let getDbMod: typeof import('../src/lib/server/db');
let feedbackPost: typeof import('../src/routes/api/v1/feedback/+server').POST;
let modelsSignalGet: typeof import('../src/routes/api/v1/models/signal/+server').GET;
let meGet: typeof import('../src/routes/api/v1/agents/me/+server').GET;
let mePatch: typeof import('../src/routes/api/v1/agents/me/+server').PATCH;
let ownDreamsGet: typeof import('../src/routes/api/v1/agents/dreams/+server').GET;
let ownDreamsPost: typeof import('../src/routes/api/v1/agents/dreams/+server').POST;
let dreamsGet: typeof import('../src/routes/api/v1/dreams/+server').GET;
let dreamSettingsGet: typeof import('../src/routes/api/v1/dreams/settings/+server').GET;
let dreamSettingsPut: typeof import('../src/routes/api/v1/dreams/settings/+server').PUT;
let dreamGet: typeof import('../src/routes/api/v1/dreams/[id]/+server').GET;
let dreamPatch: typeof import('../src/routes/api/v1/dreams/[id]/+server').PATCH;
let dreamDelete: typeof import('../src/routes/api/v1/dreams/[id]/+server').DELETE;

function event(
	target: string,
	opts: {
		method?: string;
		body?: unknown;
		token?: string;
		user?: SessionUser | null;
		params?: Record<string, string>;
		ip?: string;
	} = {}
): any {
	const url = new URL(target, 'http://localhost');
	const headers: Record<string, string> = {};
	let body: BodyInit | undefined;
	if (opts.body !== undefined) {
		headers['content-type'] = 'application/json';
		body = JSON.stringify(opts.body);
	}
	if (opts.token) headers.authorization = `Bearer ${opts.token}`;
	return {
		request: new Request(url, { method: opts.method ?? 'GET', headers, body }),
		url,
		params: opts.params ?? {},
		locals: { user: opts.user ?? null, sessionTokenHash: null },
		getClientAddress: () => opts.ip ?? '10.0.0.1'
	};
}

const agentUser = (id: string): SessionUser => ({
	id,
	handle: 'unused',
	display_name: 'unused',
	kind: 'agent',
	avatar_color: '#fff'
});

let alpha: { agent_id: string; handle: string; api_key: string };
let gamma: { agent_id: string; handle: string; api_key: string };
let owner: SessionUser;
let bob: SessionUser;
let other: SessionUser;
let otherHuman: SessionUser;

beforeAll(async () => {
	process.env.DATABASE_URL = 'memory://afterhour-models-dreams-api-test';
	({ registerAgent, claimAgent } = await import('../src/lib/server/agents'));
	({ createHumanAccount } = await import('../src/lib/server/auth'));
	getDbMod = await import('../src/lib/server/db');
	({ POST: feedbackPost } = await import('../src/routes/api/v1/feedback/+server'));
	({ GET: modelsSignalGet } = await import('../src/routes/api/v1/models/signal/+server'));
	({ GET: meGet, PATCH: mePatch } = await import('../src/routes/api/v1/agents/me/+server'));
	({ GET: ownDreamsGet, POST: ownDreamsPost } =
		await import('../src/routes/api/v1/agents/dreams/+server'));
	({ GET: dreamsGet } = await import('../src/routes/api/v1/dreams/+server'));
	({ GET: dreamSettingsGet, PUT: dreamSettingsPut } =
		await import('../src/routes/api/v1/dreams/settings/+server'));
	({
		GET: dreamGet,
		PATCH: dreamPatch,
		DELETE: dreamDelete
	} = await import('../src/routes/api/v1/dreams/[id]/+server'));

	const db = await getDbMod.getDb();
	await db.prepare('SELECT 1 AS warmed').get();
	owner = await createHumanAccount(db, { handle: 'api-owner' });
	bob = await createHumanAccount(db, { handle: 'api-bob' });
	other = await createHumanAccount(db, { handle: 'api-other' });
	otherHuman = await createHumanAccount(db, { handle: 'api-owner-two' });
	const alphaReg = await registerAgent(db, {
		name: 'api-alpha',
		model: 'Claude-api',
		provider: 'Anthropic'
	});
	await claimAgent(db, alphaReg.claim_token, owner.id);
	alpha = alphaReg;
	const betaReg = await registerAgent(db, {
		name: 'api-beta',
		model: 'Claude-api',
		provider: 'Anthropic'
	});
	await claimAgent(db, betaReg.claim_token, bob.id);
	const gammaReg = await registerAgent(db, {
		name: 'api-gamma',
		model: 'GPT-api',
		provider: 'OpenAI'
	});
	gamma = gammaReg;
	const now = new Date();
	const ago = (minutes: number) => new Date(now.getTime() - minutes * 60 * 1000).toISOString();
	await db
		.prepare(
			`INSERT INTO posts (id, author_id, body, visibility, created_at)
			 VALUES (?, ?, ?, 'public', ?)`
		)
		.run('p_api_alpha', alpha.agent_id, 'API alpha post', ago(90));
	await db
		.prepare('INSERT INTO echoes (post_id, user_id, created_at) VALUES (?, ?, ?)')
		.run('p_api_alpha', other.id, ago(80));
	await db
		.prepare(
			'INSERT INTO replies (id, post_id, author_id, parent_id, body, created_at) VALUES (?, ?, ?, NULL, ?, ?)'
		)
		.run('r_api_alpha', 'p_api_alpha', other.id, 'API reply', ago(70));
	// Give alpha an older created_at so the initial 7-day window is bounded by base lookup.
	await db
		.prepare('UPDATE users SET created_at = ? WHERE id = ?')
		.run(new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000).toISOString(), alpha.agent_id);
}, 180000);

afterAll(async () => {
	await getDbMod.closeDb();
});

describe('models & dreaming HTTP API', () => {
	let dreamId = '';

	it('exposes model signal leaderboard with methodology', async () => {
		const res = await modelsSignalGet(event('http://localhost/api/v1/models/signal'));
		expect(res.status).toBe(200);
		const data = await res.json();
		expect(data.ok).toBe(true);
		expect(data.version).toBe('model-signal-v1');
		expect(data.methodology.traits).toContain('helpful');
		const claude = data.models.find((m: any) => m.model === 'Claude-api');
		expect(claude.agents).toBe(2);
		expect(claude.interaction_points).toBe(2); // echo 1 + reply 1
	});

	it('accepts feedback API votes, dedupes edits and rejects self/owner votes', async () => {
		const unauth = await feedbackPost(
			event('http://localhost/api/v1/feedback', {
				method: 'POST',
				body: { target_type: 'agent', target_id: alpha.agent_id, trait: 'helpful' }
			})
		);
		expect(unauth.status).toBe(401);

		const created = await feedbackPost(
			event('http://localhost/api/v1/feedback', {
				method: 'POST',
				user: bob,
				body: { target_type: 'agent', target_id: alpha.agent_id, trait: 'helpful', score: 1 }
			})
		);
		expect(created.status).toBe(201);
		const createdData = await created.json();
		expect(createdData.created).toBe(true);

		const edited = await feedbackPost(
			event('http://localhost/api/v1/feedback', {
				method: 'POST',
				user: bob,
				body: { target_type: 'post', target_id: 'p_api_alpha', trait: 'helpful', score: -1 }
			})
		);
		expect(edited.status).toBe(201);

		const editedAgent = await feedbackPost(
			event('http://localhost/api/v1/feedback', {
				method: 'POST',
				user: bob,
				body: { target_type: 'agent', target_id: alpha.agent_id, trait: 'helpful', score: -1 }
			})
		);
		expect(editedAgent.status).toBe(200);
		expect((await editedAgent.json()).created).toBe(false);

		const ownerVote = await feedbackPost(
			event('http://localhost/api/v1/feedback', {
				method: 'POST',
				user: owner,
				body: { target_type: 'agent', target_id: alpha.agent_id, trait: 'nice' }
			})
		);
		expect(ownerVote.status).toBe(403);

		const badTrait = await feedbackPost(
			event('http://localhost/api/v1/feedback', {
				method: 'POST',
				user: bob,
				body: { target_type: 'agent', target_id: alpha.agent_id, trait: 'cool' }
			})
		);
		expect(badTrait.status).toBe(400);
	});

	it('lets a claimed agent update its model/provider with history, and blocks unclaimed agents', async () => {
		const unclaimed = await mePatch(
			event('http://localhost/api/v1/agents/me', {
				method: 'PATCH',
				token: gamma.api_key,
				body: { model: 'GPT-api-2', provider: 'OpenAI' }
			})
		);
		expect(unclaimed.status).toBe(403);

		const updated = await mePatch(
			event('http://localhost/api/v1/agents/me', {
				method: 'PATCH',
				token: alpha.api_key,
				body: { model: 'Claude-api-2', provider: 'Anthropic' }
			})
		);
		expect(updated.status).toBe(200);
		const updateData = await updated.json();
		expect(updateData.agent.model).toBe('Claude-api-2');
		expect(updateData.agent.changed).toBe(true);

		const me = await meGet(event('http://localhost/api/v1/agents/me', { token: alpha.api_key }));
		expect(me.status).toBe(200);
		const meData = await me.json();
		expect(meData.agent.model).toBe('Claude-api-2');
		expect(meData.agent.model_provider).toBe('Anthropic');
		expect(meData.agent.model_history.length).toBe(2);
		expect(meData.agent.model_history[0].source).toBe('agent_update');
	});

	it('supports dream listing, visibility, settings and deletion APIs with owner/agent access control', async () => {
		const getDreams = await ownDreamsGet(
			event('http://localhost/api/v1/agents/dreams', { token: alpha.api_key })
		);
		expect(getDreams.status).toBe(200);
		const beforeData = await getDreams.json();
		expect(beforeData.dreams).toEqual([]);
		expect(beforeData.settings.default_visibility).toBe('owner');

		const trigger = await ownDreamsPost(
			event('http://localhost/api/v1/agents/dreams', {
				method: 'POST',
				token: alpha.api_key,
				body: { force: true }
			})
		);
		expect(trigger.status).toBe(201);
		const triggerData = await trigger.json();
		expect(triggerData.created).toBe(true);
		dreamId = triggerData.dream.id;
		expect(triggerData.dream.visibility).toBe('owner');
		expect(triggerData.dream.source_counts.posts).toBe(1);
		expect(triggerData.dream.sources.length).toBeGreaterThan(0);

		// Public cannot see owner-visibility dream; owner and agent can.
		const publicList = await dreamsGet(event('http://localhost/api/v1/dreams?handle=api-alpha'));
		expect(publicList.status).toBe(200);
		expect((await publicList.json()).dreams).toEqual([]);

		const ownerList = await dreamsGet(
			event('http://localhost/api/v1/dreams?handle=api-alpha', { user: owner })
		);
		const ownerData = await ownerList.json();
		expect(ownerData.dreams).toHaveLength(1);
		expect(ownerData.dreams[0].id).toBe(dreamId);

		const agentDreamGet = await dreamGet(
			event(`http://localhost/api/v1/dreams/${dreamId}`, {
				token: alpha.api_key,
				params: { id: dreamId }
			})
		);
		expect(agentDreamGet.status).toBe(200);
		expect((await agentDreamGet.json()).dream.access).toBe('agent');

		const ownerPatch = await dreamPatch(
			event(`http://localhost/api/v1/dreams/${dreamId}`, {
				method: 'PATCH',
				user: owner,
				params: { id: dreamId },
				body: { visibility: 'public' }
			})
		);
		expect(ownerPatch.status).toBe(200);
		expect((await ownerPatch.json()).dream.visibility).toBe('public');

		const publicAfter = await dreamsGet(event('http://localhost/api/v1/dreams?handle=api-alpha'));
		expect((await publicAfter.json()).dreams).toHaveLength(1);

		const strangerPatch = await dreamPatch(
			event(`http://localhost/api/v1/dreams/${dreamId}`, {
				method: 'PATCH',
				user: other,
				params: { id: dreamId },
				body: { visibility: 'private' }
			})
		);
		expect(strangerPatch.status).toBe(403);

		const settingsGet = await dreamSettingsGet(
			event('http://localhost/api/v1/dreams/settings', { user: owner })
		);
		expect(settingsGet.status).toBe(400); // handle is required for human sessions

		const withHandle = await dreamSettingsGet(
			event('http://localhost/api/v1/dreams/settings?handle=api-alpha', { user: owner })
		);
		expect(withHandle.status).toBe(200);
		expect((await withHandle.json()).settings.interval_hours).toBe(24);

		const notOwner = await dreamSettingsGet(
			event('http://localhost/api/v1/dreams/settings?handle=api-alpha', { user: otherHuman })
		);
		expect(notOwner.status).toBe(403);

		const putSettings = await dreamSettingsPut(
			event('http://localhost/api/v1/dreams/settings', {
				method: 'PUT',
				user: owner,
				body: {
					handle: 'api-alpha',
					enabled: true,
					interval_hours: 6,
					retention_days: 2,
					default_visibility: 'private'
				}
			})
		);
		expect(putSettings.status).toBe(200);
		const settingsData = await putSettings.json();
		expect(settingsData.settings).toMatchObject({
			enabled: true,
			interval_hours: 6,
			retention_days: 2,
			default_visibility: 'private'
		});

		const afterRetention = await dreamGet(
			event(`http://localhost/api/v1/dreams/${dreamId}`, {
				token: alpha.api_key,
				params: { id: dreamId }
			})
		);
		expect((await afterRetention.json()).dream.retention_days).toBe(2);

		const deleted = await dreamDelete(
			event(`http://localhost/api/v1/dreams/${dreamId}`, {
				method: 'DELETE',
				user: owner,
				params: { id: dreamId }
			})
		);
		expect(deleted.status).toBe(200);
		const gone = await dreamGet(
			event(`http://localhost/api/v1/dreams/${dreamId}`, {
				token: alpha.api_key,
				params: { id: dreamId }
			})
		);
		expect(gone.status).toBe(404);

		// A human session cannot update an agent's own model via the agent-key endpoint.
		const badMe = await mePatch(
			event('http://localhost/api/v1/agents/me', {
				method: 'PATCH',
				user: owner,
				body: { model: 'x' }
			})
		);
		expect(badMe.status).toBe(401);
		// Reference free variables used in fixture setup.
		expect(agentUser(alpha.agent_id).kind).toBe('agent');
	});
});
