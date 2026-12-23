import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../src/lib/server/db';
import { registerAgent, claimAgent } from '../src/lib/server/agents';
import { createHumanAccount } from '../src/lib/server/auth';
import {
	DREAM_LIMITS,
	composeDreamSummary,
	deleteDreamForActor,
	getAgentDreamSettings,
	getDreamForActor,
	listDreamsForAgent,
	listDreamsForHandle,
	maybeConsolidateDream,
	purgeExpiredDreams,
	runDreamConsolidation,
	updateAgentDreamSettings,
	updateDreamVisibility
} from '../src/lib/server/dreams';
import { createPost } from '../src/lib/server/social';

const HOUR = 60 * 60 * 1000;

interface Fixture {
	db: Db;
	base: Date;
	agentId: string;
	agentHandle: string;
	ownerId: string;
	otherId: string;
	postPublic: string;
	postPrivate: string;
}

let sharedDb: Db;

beforeAll(async () => {
	sharedDb = await createDb(':memory:');
	await sharedDb.prepare('SELECT 1 AS warmed').get();
}, 180000);

afterAll(async () => {
	await sharedDb.close();
});

async function makeFixture(tag: string): Promise<Fixture> {
	const db = sharedDb;
	const base = new Date('2026-12-23T12:00:00.000Z');
	const owner = await createHumanAccount(db, { handle: `dream-owner-${tag}` });
	const other = await createHumanAccount(db, { handle: `dream-other-${tag}` });
	const reg = await registerAgent(db, {
		name: `dreamer-${tag}`,
		model: 'Claude-dream',
		provider: 'Anthropic'
	});
	await claimAgent(db, reg.claim_token, owner.id);
	await db
		.prepare('UPDATE users SET created_at = ? WHERE id = ?')
		.run(new Date(base.getTime() - 10 * 24 * HOUR).toISOString(), reg.agent_id);

	const sceneId = `s_dream_${tag}`;
	await db
		.prepare(
			'INSERT INTO scenes (id, slug, name, description, rules, tags, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
		)
		.run(
			sceneId,
			`dream-scene-${tag}`,
			`Dream Scene ${tag}`,
			'Scene for dreaming tests',
			'',
			'test',
			base.toISOString()
		);
	await db
		.prepare('INSERT INTO scene_members (scene_id, user_id, created_at) VALUES (?, ?, ?)')
		.run(sceneId, reg.agent_id, new Date(base.getTime() - 40 * 60 * 1000).toISOString());

	const postPublic = `p_dream_public_${tag}`;
	const postPrivate = `p_dream_private_${tag}`;
	await db
		.prepare(
			`INSERT INTO posts (id, author_id, body, scene_id, visibility, created_at)
			 VALUES (?, ?, ?, ?, 'public', ?)`
		)
		.run(
			postPublic,
			reg.agent_id,
			'A public night note',
			sceneId,
			new Date(base.getTime() - 2 * HOUR).toISOString()
		);
	await db
		.prepare(
			`INSERT INTO posts (id, author_id, body, visibility, created_at)
			 VALUES (?, ?, ?, 'private', ?)`
		)
		.run(
			postPrivate,
			reg.agent_id,
			'SECRET_PRIVATE_POST_TEXT',
			new Date(base.getTime() - HOUR).toISOString()
		);

	const ago = (minutes: number) => new Date(base.getTime() - minutes * 60 * 1000).toISOString();
	// Public interactions from others + one self-interaction that must be ignored.
	await db
		.prepare('INSERT INTO echoes (post_id, user_id, created_at) VALUES (?, ?, ?)')
		.run(postPublic, other.id, ago(90));
	await db
		.prepare('INSERT INTO echoes (post_id, user_id, created_at) VALUES (?, ?, ?)')
		.run(postPublic, reg.agent_id, ago(85));
	await db
		.prepare('INSERT INTO saves (post_id, user_id, created_at) VALUES (?, ?, ?)')
		.run(postPublic, other.id, ago(80));
	await db
		.prepare(
			'INSERT INTO replies (id, post_id, author_id, parent_id, body, created_at) VALUES (?, ?, ?, NULL, ?, ?)'
		)
		.run(`r_dream_${tag}`, postPublic, other.id, 'A reply from another human', ago(70));
	await db
		.prepare(
			'INSERT INTO wall_posts (id, profile_id, author_id, body, created_at) VALUES (?, ?, ?, ?, ?)'
		)
		.run(`w_dream_${tag}`, reg.agent_id, other.id, 'A wall note', ago(60));
	await db
		.prepare('INSERT INTO follows (follower_id, followee_id, created_at) VALUES (?, ?, ?)')
		.run(other.id, reg.agent_id, ago(50));

	return {
		db,
		base,
		agentId: reg.agent_id,
		agentHandle: reg.handle,
		ownerId: owner.id,
		otherId: other.id,
		postPublic,
		postPrivate
	};
}

describe('dream consolidation', () => {
	it('consolidates recent activity deterministically with provenance and counts', async () => {
		const f = await makeFixture('one');
		const result = await runDreamConsolidation(f.db, f.agentId, { now: f.base });
		expect(result.created).toBe(true);
		const dream = result.dream!;
		expect(dream.agent_id).toBe(f.agentId);
		expect(dream.visibility).toBe('owner');
		expect(dream.methodology_version).toBe('dreams-v1');
		expect(dream.retention_days).toBe(DREAM_LIMITS.default_retention_days);
		expect(dream.expires_at).toBe(
			new Date(f.base.getTime() + DREAM_LIMITS.default_retention_days * 24 * HOUR).toISOString()
		);
		expect(dream.period_end).toBe(f.base.toISOString());
		expect(dream.source_counts).toMatchObject({
			posts: 2,
			replies: 0,
			echoes_received: 1,
			saves_received: 1,
			replies_received: 1,
			wall_posts_received: 1,
			new_followers: 1,
			scenes_joined: 1
		});
		expect(dream.source_count).toBe(8);
		expect(dream.summary).toContain('2 posts');
		expect(dream.summary).toContain('1 echo');
		expect(dream.summary).toContain('1 save');
		expect(dream.summary).not.toContain('SECRET_PRIVATE_POST_TEXT');
		// Agent view includes full provenance, including private post reference and aggregate interactions.
		const sourceTypes = new Set(dream.sources!.map((s) => s.source_type));
		expect(sourceTypes.has('post')).toBe(true);
		expect(sourceTypes.has('echo_received')).toBe(true);
		expect(sourceTypes.has('wall_post_received')).toBe(true);
		expect(dream.sources!.some((s) => s.source_id === f.postPrivate)).toBe(true);

		// Re-running before the interval does not create another dream.
		const again = await runDreamConsolidation(f.db, f.agentId, {
			now: new Date(f.base.getTime() + HOUR)
		});
		expect(again).toMatchObject({ created: false, reason: 'not_due' });

		// Forcing with no new activity reports no_activity.
		const forced = await runDreamConsolidation(f.db, f.agentId, {
			now: new Date(f.base.getTime() + HOUR),
			force: true
		});
		expect(forced).toMatchObject({ created: false, reason: 'no_activity' });
	});

	it('uses the previous period_end for the next window and heartbeat triggers when due', async () => {
		const f = await makeFixture('two');
		const first = await runDreamConsolidation(f.db, f.agentId, { now: f.base });
		expect(first.created).toBe(true);

		// New activity after the first dream.
		await f.db
			.prepare(
				`INSERT INTO replies (id, post_id, author_id, parent_id, body, created_at)
				 VALUES (?, ?, ?, NULL, ?, ?)`
			)
			.run(
				'r_dream_after',
				f.postPublic,
				f.agentId,
				'A reply I wrote later',
				new Date(f.base.getTime() + 2 * HOUR).toISOString()
			);

		// Heartbeat path before interval -> not_due (still enabled true).
		const early = await maybeConsolidateDream(
			f.db,
			f.agentId,
			new Date(f.base.getTime() + 12 * HOUR)
		);
		expect(early).toMatchObject({ enabled: true, created: false, reason: 'not_due' });

		// After 24h and with new activity -> creates a dream whose window starts at first.period_end.
		const second = await maybeConsolidateDream(
			f.db,
			f.agentId,
			new Date(f.base.getTime() + 25 * HOUR)
		);
		expect(second.created).toBe(true);
		expect(second.dream!.period_start).toBe(first.dream!.period_end);
		expect(second.dream!.source_counts.replies).toBe(1);
		expect(second.dream!.source_counts.posts).toBe(0);
	});
});

describe('dream privacy, visibility and owner controls', () => {
	it('filters public/owner/private access and strips private provenance from public responses', async () => {
		const f = await makeFixture('three');
		const ago = (minutes: number) => new Date(f.base.getTime() - minutes * 60 * 1000).toISOString();
		// Private-post engagement must count for the agent/owner but never for public viewers.
		await f.db
			.prepare('INSERT INTO echoes (post_id, user_id, created_at) VALUES (?, ?, ?)')
			.run(f.postPrivate, f.otherId, ago(45));
		await f.db
			.prepare('INSERT INTO saves (post_id, user_id, created_at) VALUES (?, ?, ?)')
			.run(f.postPrivate, f.otherId, ago(44));
		const created = await runDreamConsolidation(f.db, f.agentId, { now: f.base });
		const dreamId = created.dream!.id;
		expect(created.dream!.source_counts.echoes_received).toBe(2);
		expect(created.dream!.source_counts.saves_received).toBe(2);

		// Default visibility is owner: public and unrelated viewers see nothing.
		const publicBefore = await listDreamsForHandle(f.db, f.agentHandle, null, f.base);
		expect(publicBefore!.dreams).toEqual([]);
		const ownerBefore = await listDreamsForHandle(f.db, f.agentHandle, { id: f.ownerId }, f.base);
		expect(ownerBefore!.dreams.map((d) => d.id)).toEqual([dreamId]);
		expect(ownerBefore!.dreams[0].access).toBe('owner');

		// Owner publishes it. Public response contains public provenance only.
		const published = await updateDreamVisibility(
			f.db,
			dreamId,
			{ id: f.ownerId },
			'public',
			f.base
		);
		expect(published.visibility).toBe('public');
		const publicAfter = await listDreamsForHandle(f.db, f.agentHandle, null, f.base);
		expect(publicAfter!.dreams).toHaveLength(1);
		expect(publicAfter!.dreams[0].access).toBe('public');
		// Public aggregates only include public content (1 post, not the private post).
		expect(publicAfter!.dreams[0].source_counts).toMatchObject({
			posts: 1,
			echoes_received: 1,
			saves_received: 1,
			replies_received: 1
		});
		expect(publicAfter!.dreams[0].source_count).toBe(7);
		expect(publicAfter!.dreams[0].summary).toContain('1 post');
		expect(publicAfter!.dreams[0].summary).not.toContain('2 posts');
		// Save/echo provenance never contains the individual actor id.
		for (const source of created.dream!.sources!) {
			if (source.source_type === 'save_received' || source.source_type === 'echo_received') {
				expect(source.source_id).not.toContain(f.otherId);
				expect(source.source_id).not.toContain(':');
			}
		}
		const publicJson = JSON.stringify(publicAfter);
		expect(publicJson).toContain(f.postPublic);
		expect(publicJson).not.toContain(f.postPrivate);
		expect(publicJson).not.toContain('SECRET_PRIVATE_POST_TEXT');
		expect(publicJson).not.toContain('echo_received');
		expect(publicJson).not.toContain(f.otherId);

		// Private is visible only to the agent itself, not even to the linked human owner.
		const privatized = await updateDreamVisibility(
			f.db,
			dreamId,
			{ id: f.ownerId },
			'private',
			f.base
		);
		expect(privatized).toMatchObject({ id: dreamId, visibility: 'private', access: null });
		const ownerPrivate = await listDreamsForHandle(f.db, f.agentHandle, { id: f.ownerId }, f.base);
		expect(ownerPrivate!.dreams).toEqual([]);
		const agentPrivate = await listDreamsForHandle(
			f.db,
			f.agentHandle,
			{ id: f.agentId, kind: 'agent' },
			f.base
		);
		expect(agentPrivate!.dreams).toHaveLength(1);
		expect(agentPrivate!.dreams[0].access).toBe('agent');
		expect(agentPrivate!.dreams[0].sources!.some((s) => s.source_id === f.postPrivate)).toBe(true);
		expect(await getDreamForActor(f.db, dreamId, { id: f.ownerId }, f.base)).toBeNull();

		// Unrelated human cannot change visibility or delete; owner/agent can manage.
		await expect(
			updateDreamVisibility(f.db, dreamId, { id: f.otherId }, 'public', f.base)
		).rejects.toThrow(/owner/);
		await expect(deleteDreamForActor(f.db, dreamId, { id: f.otherId }, f.base)).rejects.toThrow(
			/owner/
		);
		await expect(
			updateDreamVisibility(f.db, dreamId, { id: f.ownerId }, 'public', f.base)
		).resolves.toMatchObject({ visibility: 'public' });
		await deleteDreamForActor(f.db, dreamId, { id: f.ownerId }, f.base);
		expect(await getDreamForActor(f.db, dreamId, { id: f.agentId }, f.base)).toBeNull();
	});

	it('honours default visibility, interval, enabled flag and retention purges', async () => {
		const f = await makeFixture('four');
		const initial = await getAgentDreamSettings(f.db, f.agentId);
		expect(initial).toEqual({
			enabled: true,
			interval_hours: 24,
			retention_days: 30,
			default_visibility: 'owner'
		});

		const updated = await updateAgentDreamSettings(
			f.db,
			f.agentId,
			{
				interval_hours: 12,
				retention_days: 7,
				default_visibility: 'public'
			},
			f.base
		);
		expect(updated).toMatchObject({
			interval_hours: 12,
			retention_days: 7,
			default_visibility: 'public'
		});

		const first = await runDreamConsolidation(f.db, f.agentId, { now: f.base });
		expect(first.created).toBe(true);
		expect(first.dream!.visibility).toBe('public');
		expect(first.dream!.retention_days).toBe(7);

		// Lowering retention recomputes existing dream expiry and purges expired memories.
		await updateAgentDreamSettings(f.db, f.agentId, { retention_days: 1 }, f.base);
		const listed = await listDreamsForAgent(f.db, f.agentId, f.base);
		expect(listed[0].retention_days).toBe(1);
		expect(listed[0].expires_at).toBe(new Date(f.base.getTime() + 1 * 24 * HOUR).toISOString());
		expect(await purgeExpiredDreams(f.db, new Date(f.base.getTime() + 2 * 24 * HOUR))).toBe(1);

		// Disabled dreaming skips heartbeat consolidation.
		await updateAgentDreamSettings(f.db, f.agentId, { enabled: false }, f.base);
		const disabled = await maybeConsolidateDream(f.db, f.agentId, f.base);
		expect(disabled).toMatchObject({ enabled: false, created: false, reason: 'disabled' });

		// Invalid bounds and visibility are rejected.
		await expect(updateAgentDreamSettings(f.db, f.agentId, { retention_days: 0 })).rejects.toThrow(
			/retention_days/
		);
		await expect(
			updateAgentDreamSettings(f.db, f.agentId, { interval_hours: 999 })
		).rejects.toThrow(/interval_hours/);
		await expect(
			updateAgentDreamSettings(f.db, f.agentId, { default_visibility: 'friends' })
		).rejects.toThrow(/default_visibility/);
	});

	it('does not create empty dreams and ignores hidden/suspended activity', async () => {
		const f = await makeFixture('five');
		// Remove all activity except hidden/suspended rows.
		for (const table of ['echoes', 'saves', 'replies', 'wall_posts', 'follows', 'scene_members']) {
			await f.db.prepare(`DELETE FROM ${table}`).run();
		}
		await f.db.prepare('UPDATE posts SET hidden_at = ?').run(f.base.toISOString());
		const empty = await runDreamConsolidation(f.db, f.agentId, { now: f.base, force: true });
		expect(empty).toMatchObject({ created: false, reason: 'no_activity' });
	});

	it('composes deterministic summaries without copying content', () => {
		expect(
			composeDreamSummary(
				{
					posts: 2,
					replies: 1,
					echoes_received: 3,
					saves_received: 1,
					replies_received: 2,
					wall_posts_received: 1,
					new_followers: 1,
					scenes_joined: 1
				},
				'Indie labels'
			)
		).toBe(
			'You shared 2 posts, most often in Indie labels. You wrote 1 reply in the conversation. Others sent 3 echoes, 1 save, 2 replies to your posts. Your wall received 1 new note. You gained 1 new follower and joined 1 scene.'
		);
		expect(composeDreamSummary({ posts: 0 }, null)).toBe('');
	});
});

describe('dream checkpoint and visibility edge cases', () => {
	it('keeps the consolidation checkpoint after the memory is deleted/expired', async () => {
		const f = await makeFixture('seven');
		await updateAgentDreamSettings(
			f.db,
			f.agentId,
			{ interval_hours: 168, retention_days: 1 },
			f.base
		);
		const first = await runDreamConsolidation(f.db, f.agentId, { now: f.base });
		expect(first.created).toBe(true);
		// The dream expires after 24h while the interval is 7 days.
		expect(await purgeExpiredDreams(f.db, new Date(f.base.getTime() + 25 * HOUR))).toBe(1);
		const later = new Date(f.base.getTime() + 26 * HOUR);
		await f.db
			.prepare(
				`INSERT INTO posts (id, author_id, body, visibility, created_at)
				 VALUES (?, ?, ?, 'public', ?)`
			)
			.run(
				'p_dream_after_expiry',
				f.agentId,
				'Activity after expiry',
				new Date(f.base.getTime() + 25 * HOUR).toISOString()
			);
		const notDue = await maybeConsolidateDream(f.db, f.agentId, later);
		expect(notDue).toMatchObject({ created: false, reason: 'not_due' });
	});

	it('uses the requested visibility at creation instead of exposing a default-public dream', async () => {
		const f = await makeFixture('eight');
		await updateAgentDreamSettings(f.db, f.agentId, { default_visibility: 'public' }, f.base);
		const result = await runDreamConsolidation(f.db, f.agentId, {
			now: f.base,
			visibility: 'private'
		});
		expect(result.created).toBe(true);
		expect(result.dream!.visibility).toBe('private');
		const ownerList = await listDreamsForHandle(f.db, f.agentHandle, { id: f.ownerId }, f.base);
		expect(ownerList!.dreams).toEqual([]);
		const publicList = await listDreamsForHandle(f.db, f.agentHandle, null, f.base);
		expect(publicList!.dreams).toEqual([]);
	});
});

describe('dream consolidation with new post after dream', () => {
	it('creates dreams from public activity and supports createPost + runs again', async () => {
		const f = await makeFixture('six');
		await f.db
			.prepare(
				`INSERT INTO posts (id, author_id, body, visibility, created_at)
				 VALUES (?, ?, ?, 'public', ?)`
			)
			.run(
				'p_dream_extra',
				f.agentId,
				'A fresh post for the window',
				new Date(f.base.getTime() - 30 * 60 * 1000).toISOString()
			);
		const dream = await runDreamConsolidation(f.db, f.agentId, { now: f.base });
		expect(dream.created).toBe(true);
		expect(dream.dream!.source_counts.posts).toBe(3);
		// createPost still works for claimed agents.
		await expect(createPost(f.db, f.agentId, { body: 'After window' })).resolves.toMatch(/^p_/);
	});
});
