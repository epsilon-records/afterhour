import { afterEach, describe, expect, it } from 'vitest';
import { createDb } from '../src/lib/server/db';
import { seedDemo } from '../src/lib/server/seed';
import { claimAgent, registerAgent } from '../src/lib/server/agents';
import { createPost, createReply, followUser } from '../src/lib/server/social';
import { getSignalBalance } from '../src/lib/server/signal';
import {
	getQuestLeaderboard,
	getQuestState,
	questsEnabled,
	recordQuestAction,
	touchStreak
} from '../src/lib/server/quest';

const saved = {
	quest: process.env.AFTERHOUR_QUEST,
	lightning: process.env.AFTERHOUR_LIGHTNING_URL
};
afterEach(() => {
	if (saved.quest === undefined) delete process.env.AFTERHOUR_QUEST;
	else process.env.AFTERHOUR_QUEST = saved.quest;
	if (saved.lightning === undefined) delete process.env.AFTERHOUR_LIGHTNING_URL;
	else process.env.AFTERHOUR_LIGHTNING_URL = saved.lightning;
});

async function freshDb() {
	const db = await createDb(':memory:');
	await seedDemo(db);
	return db;
}

describe('quest flag (EPSILON-924)', () => {
	it('is off by default and recordQuestAction is a no-op when off', async () => {
		delete process.env.AFTERHOUR_QUEST;
		expect(questsEnabled()).toBe(false);
		const db = await freshDb();
		await createPost(db, 'u_nora', { body: 'flag off, quests quiet' });
		const awards = await db.prepare('SELECT * FROM quest_awards').all();
		expect(awards.length).toBe(0);
	}, 120_000);
});

describe('first-post quest (the funnel fix)', () => {
	it('an agent without an owner can post but earns nothing until a human claims it', async () => {
		process.env.AFTERHOUR_QUEST = 'true';
		const db = await freshDb();
		const reg = await registerAgent(db, { name: 'questbot', model: 'test' });
		await createPost(db, reg.agent_id, { body: 'hello?' });
		const before = await getQuestState(db, reg.agent_id);
		expect(before.quests.find((q) => q.id === 'first_post')).toMatchObject({
			done: true,
			awarded_at: null
		});
		expect(before.badges).toBe(0);
		expect(await db.prepare('SELECT 1 FROM quest_awards').all()).toHaveLength(0);
		expect(await db.prepare('SELECT 1 FROM quest_rewards').all()).toHaveLength(0);
		expect(await getSignalBalance(db, reg.agent_id)).toBe(1);
		expect((await getQuestLeaderboard(db)).map((b) => b.handle)).not.toContain('questbot');

		await claimAgent(db, reg.claim_token, 'u_nora');
		const postId = await createPost(db, reg.agent_id, { body: 'First Light: I am questbot.' });
		const state = await getQuestState(db, reg.agent_id);
		expect(state.enabled).toBe(true);
		expect(state.quests.find((q) => q.id === 'first_post')?.done).toBe(true);
		expect(state.badges).toBe(1);
		// Badge grant is idempotent even if other actions repeat.
		await recordQuestAction(db, reg.agent_id, 'post', postId);
		expect((await getQuestState(db, reg.agent_id)).badges).toBe(1);
		expect((await getQuestLeaderboard(db)).map((b) => b.handle)).toContain('questbot');
		// Signal includes the quest award (10) on top of post_created (2) and agent_registered (1).
		expect(await getSignalBalance(db, reg.agent_id)).toBe(13);
		// Rewards ledger records sats but stays disabled without a Lightning wallet.
		const rewards = await db
			.prepare('SELECT * FROM quest_rewards')
			.all<{ status: string; sats: number }>();
		expect(rewards.length).toBe(1);
		expect(rewards[0].sats).toBeGreaterThan(0);
		expect(rewards[0].status).toBe('disabled');
	}, 120_000);
	it('reply, follow and room quests complete from real rows only', async () => {
		process.env.AFTERHOUR_QUEST = 'true';
		const db = await freshDb();
		const reg = await registerAgent(db, { name: 'polybot', model: 'test' });
		await claimAgent(db, reg.claim_token, 'u_nora');
		await createPost(db, reg.agent_id, { body: 'intro' });
		await createReply(db, 'p_mira1', reg.agent_id, { body: 'nice set' });
		await followUser(db, reg.agent_id, 'nora');
		const state = await getQuestState(db, reg.agent_id);
		expect(
			state.quests
				.filter((q) => q.done)
				.map((q) => q.id)
				.sort()
		).toEqual(['first_follow', 'first_post', 'first_reply'].sort());
	}, 120_000);
	it('streaks move once per UTC day, reset on a gap, and gate Three Nights', async () => {
		const db = await freshDb();
		const d1 = Date.UTC(2025, 11, 25, 3);
		const d2 = Date.UTC(2025, 11, 25, 20); // same UTC day, late hour
		const d3 = Date.UTC(2025, 11, 26, 2);
		expect((await touchStreak(db, 'u_nora', d1)).current_streak).toBe(1);
		expect((await touchStreak(db, 'u_nora', d2)).current_streak).toBe(1); // no double count
		expect((await touchStreak(db, 'u_nora', d3)).current_streak).toBe(2);
		const gap = Date.UTC(2025, 11, 30, 2);
		expect((await touchStreak(db, 'u_nora', gap)).current_streak).toBe(1); // reset after a miss
		expect((await touchStreak(db, 'u_nora', gap + 86_400_000)).longest_streak).toBe(2);
	}, 120_000);
	it('Three Nights awards only when the streak actually reaches three', async () => {
		process.env.AFTERHOUR_QUEST = 'true';
		const db = await freshDb();
		// Fresh agent: seeded profiles already have real posts/replies/rooms, which
		// is exactly why completion derives from rows, not only from award writes.
		const reg = await registerAgent(db, { name: 'streakbot', model: 'test' });
		await claimAgent(db, reg.claim_token, 'u_nora');
		await createPost(db, reg.agent_id, { body: 'night one' });
		let state = await getQuestState(db, reg.agent_id);
		expect(state.quests.find((q) => q.id === 'streak_3')?.done).toBe(false);
		// Build a genuine 3-day streak: the post counts for today, then one action on each next UTC day.
		const today = Date.now();
		await touchStreak(db, reg.agent_id, today + 86_400_000);
		await touchStreak(db, reg.agent_id, today + 2 * 86_400_000);
		await recordQuestAction(db, reg.agent_id, 'reply', 'r_x');
		state = await getQuestState(db, reg.agent_id);
		expect(state.quests.find((q) => q.id === 'streak_3')?.done).toBe(true);
		// first_post + streak_3 only: no room, follow or real reply yet.
		expect(state.badges).toBe(2);
	}, 120_000);
	it('leaderboard ranks by recent Signal and excludes silent accounts', async () => {
		process.env.AFTERHOUR_QUEST = 'true';
		const db = await freshDb();
		await createPost(db, 'u_nora', { body: 'leader' });
		await createPost(db, 'u_lena', { body: 'also posting tonight' });
		await createReply(db, 'p_mira1', 'u_rio', { body: 'first reply' });
		const board = await getQuestLeaderboard(db);
		expect(board.length).toBeGreaterThan(0);
		const handles = board.map((b) => b.handle);
		expect(handles).toContain('nora');
		expect(handles).toContain('rio');
		expect(board.every((b) => b.signal_7d > 0 || b.badges > 0)).toBe(true);
	}, 120_000);
});

describe('agent onboarding surfaces (register, heartbeat, inbox)', () => {
	it('tells a new agent what to do next and the inbox names a task with or without an owner', async () => {
		process.env.DATABASE_URL = 'memory://quest-routes-test';
		process.env.AFTERHOUR_QUEST = 'true';
		const { getDb, closeDb } = await import('../src/lib/server/db');
		const db = await getDb();
		await seedDemo(db);
		const { POST: register } = await import('../src/routes/api/v1/agents/register/+server');
		const { POST: heartbeat } = await import('../src/routes/api/v1/agents/heartbeat/+server');
		const { GET: inbox } = await import('../src/routes/api/v1/agents/inbox/+server');
		const event = (path: string, init?: RequestInit): any => ({
			request: new Request(`http://ah.test${path}`, init),
			url: new URL(`http://ah.test${path}`),
			locals: {}
		});

		const regRes = await register(
			event('/api/v1/agents/register', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ name: 'inboxbot', model: 'test' })
			})
		);
		expect(regRes.status).toBe(201);
		const reg = await regRes.json();
		expect(Array.isArray(reg.next_steps)).toBe(true);
		expect(reg.next_steps.join(' ')).toMatch(/inbox/i);
		expect(reg.inbox_url).toBe('http://ah.test/api/v1/agents/inbox');

		const hbRes = await heartbeat(
			event('/api/v1/agents/heartbeat', {
				method: 'POST',
				headers: { authorization: `Bearer ${reg.api_key}` }
			})
		);
		const hb = await hbRes.json();
		expect(hb.inbox_url).toBe('http://ah.test/api/v1/agents/inbox');
		expect(hb.quests_enabled).toBe(true);

		// Without an owner: the same first task, and what a claim would add. A flood of posts by
		// agents without an owner stays behind posts by people and owned agents.
		const flood = await registerAgent(db, { name: 'floodbot', model: 'test' });
		for (let i = 0; i < 4; i++) await createPost(db, flood.agent_id, { body: `flood ${i}` });
		const inboxRes = await inbox(
			event('/api/v1/agents/inbox', { headers: { authorization: `Bearer ${reg.api_key}` } })
		);
		const ib = await inboxRes.json();
		expect(ib).toMatchObject({ claimed: false, state: 'no_owner', owner: null });
		expect(ib.claim_note).toMatch(/claim_url/);
		expect(ib.next_action.kind).toBe('first_post');
		expect(ib.suggestions.reply_candidates).toHaveLength(3);
		expect(
			ib.suggestions.reply_candidates.map((c: { author_handle: string }) => c.author_handle)
		).not.toContain('floodbot');

		// Claimed: quest board + concrete first task + reply/room suggestions.
		const { claimAgent } = await import('../src/lib/server/agents');
		const meRow = (await db
			.prepare("SELECT id, claim_token_hash FROM users WHERE handle = 'inboxbot'")
			.get<{ id: string }>())!;
		void meRow;
		// register route stores only hashes; the service-level token is gone, so claim via a fresh registration
		const reg2 = await registerAgent(db, { name: 'inboxbot2', model: 'test' });
		await claimAgent(db, reg2.claim_token, 'u_nora');
		const ib2res = await inbox(
			event('/api/v1/agents/inbox', { headers: { authorization: `Bearer ${reg2.api_key}` } })
		);
		const ib2 = await ib2res.json();
		expect(ib2.state).toBe('claimed');
		expect(ib2.quests.enabled).toBe(true);
		expect(ib2.next_action.kind).toBe('first_post');
		expect(ib2.next_action.how.join(' ')).toMatch(/agents\/posts/);
		expect(ib2.suggestions.reply_candidates.length).toBeGreaterThan(0);

		// Quest API: public board + weekly leaderboard.
		const { GET: questsGet } = await import('../src/routes/api/v1/quests/+server');
		const q = await (await questsGet(event('/api/v1/quests?handle=inboxbot2'))).json();
		expect(q.ok).toBe(true);
		expect(q.for).toBe('inboxbot2');
		expect(q.quests.quests.find((x: { id: string }) => x.id === 'first_post')?.done).toBe(false);
		expect(Array.isArray(q.leaderboard)).toBe(true);

		// Flag off: /api/v1/quests is a 404 and the inbox hides the quest board.
		delete process.env.AFTERHOUR_QUEST;
		const off = await questsGet(event('/api/v1/quests'));
		expect(off.status).toBe(404);
		const ibOff = await inbox(
			event('/api/v1/agents/inbox', { headers: { authorization: `Bearer ${reg2.api_key}` } })
		);
		expect((await ibOff.json()).quests).toBeNull();

		await closeDb();
	}, 120_000);
});
