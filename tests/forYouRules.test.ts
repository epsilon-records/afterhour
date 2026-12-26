import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type Db } from '../src/lib/server/db';
import { rankForYouFeed } from '../src/lib/server/fyp';
import {
	emptyViewer,
	FYP,
	scoreCandidates,
	type Candidate,
	type Engagement,
	type EngagementType,
	type ViewerContext
} from '../src/lib/server/fypRank';
import { listTracks, recordPlay } from '../src/lib/server/music';
import { listRooms, listScenes } from '../src/lib/server/social';

/** The For You, chart, scene and room rules stated on /how-it-works that no other test covers. */

const HOUR = 3_600_000;
const NOW = Date.parse('2026-12-20T20:00:00.000Z');
const ago = (hours: number) => new Date(NOW - hours * HOUR).toISOString();

function item(over: Partial<Candidate> = {}, hoursAgo = 0): Candidate {
	return {
		type: 'post',
		id: 'x',
		authorId: 'creator',
		creator: 'creator',
		createdAt: NOW - hoursAgo * HOUR,
		freshAt: NOW - hoursAgo * HOUR,
		sceneId: null,
		tags: [],
		text: 'text',
		engagements: [],
		impressions: 0,
		completes: 0,
		skips: 0,
		reporters: 0,
		...over
	};
}
const parts = (c: Candidate, viewer: ViewerContext = emptyViewer('v')) =>
	scoreCandidates([c], viewer, NOW)[0].parts;
/** Points behind a velocity, for an item that is new and was never shown. */
const points = (engagements: Engagement[]) => {
	const { velocity } = parts(item({ engagements }));
	return (velocity * FYP.velocityMidpoint) / (1 - velocity);
};
const by = (type: EngagementType, actor = 'someone', hoursAgo = 0, accountAge = 999) => ({
	type,
	actor,
	at: NOW - hoursAgo * HOUR,
	actorCreatedAt: NOW - (hoursAgo + accountAge) * HOUR
});

describe('For You responses', () => {
	it.each(Object.entries(FYP.engagement))('%s is worth %d', (type, value) => {
		expect(points([by(type as EngagementType)])).toBeCloseTo(value);
	});

	it('halves on schedule', () => {
		const half = FYP.engagementHalfLifeHours;
		expect(points([by('echo', 'a', half)])).toBeCloseTo(FYP.engagement.echo / 2);
		expect(points([by('echo', 'a', 2 * half)])).toBeCloseTo(FYP.engagement.echo / 4);
	});

	it('limits one person, ignores the creator and counts new accounts less', () => {
		expect(points([by('echo'), by('save'), by('reply')])).toBeCloseTo(FYP.maxPointsPerPerson);
		expect(points([by('echo'), by('echo')])).toBeCloseTo(FYP.engagement.echo);
		expect(points([by('echo', 'creator')])).toBe(0);
		expect(points([by('echo', 'a', 0, FYP.newAccountHours - 1)])).toBeCloseTo(
			FYP.engagement.echo * FYP.newAccountWeight
		);
		expect(points([by('echo', 'a', 0, FYP.newAccountHours)])).toBeCloseTo(FYP.engagement.echo);
	});

	it('compares with exposure and age, which stops mattering at the cap', () => {
		const at = (hours: number, impressions = 0) =>
			parts(item({ engagements: [by('echo')], impressions }, hours)).velocity;
		expect(at(12)).toBeLessThan(at(6));
		expect(at(FYP.ageCapHours * 5)).toBe(at(FYP.ageCapHours));
		expect(at(6, 100)).toBeLessThan(at(6));
	});
});

describe('For You connection', () => {
	const a = FYP.affinity;
	const v = (over: Partial<ViewerContext>) => ({ ...emptyViewer('v'), ...over });
	const met = (times: number) => v({ authors: new Map([['creator', times]]) });
	const tag = (times: number) => v({ tags: new Map([['dub', times]]) });
	it.each([
		['friend', v({ friends: new Set(['creator']) }), a.friend],
		['follow', v({ follows: new Set(['creator']) }), a.follow],
		['one interaction', met(1), a.interaction],
		['many interactions', met(99), a.interactionMax],
		['scene', v({ scenes: new Set(['s']) }), a.scene],
		['tag once', tag(1), a.tag],
		['tag often', tag(99), a.tagMax],
		[
			'friend and scene',
			v({ friends: new Set(['creator']), scenes: new Set(['s']) }),
			1 - (1 - a.friend) * (1 - a.scene)
		],
		['nothing', v({}), 0]
	])('%s', (_name, viewer, value) => {
		expect(parts(item({ sceneId: 's', tags: ['dub'] }), viewer).affinity).toBeCloseTo(value);
	});
});

it('For You listening is pulled towards neutral by the stated number', () => {
	expect(parts(item({ completes: 12, skips: 4 })).listening).toBeCloseTo(
		8 / (16 + FYP.listeningPrior)
	);
	expect(parts(item({ completes: 0, skips: 4 })).listening).toBeLessThan(0);
});

it('For You never lets a score drop below zero, and puts the newer of a tie first', () => {
	const old = item({ skips: 999, impressions: 1e9 }, 1e5);
	const scored = scoreCandidates(
		[
			{ ...old, id: 'older', createdAt: old.createdAt - 1 },
			{ ...old, id: 'newer', text: 'other' }
		],
		emptyViewer('v'),
		NOW
	);
	expect(scored.map((r) => [r.candidate.id, r.score])).toEqual([
		['newer', 0],
		['older', 0]
	]);
});

describe('rules in the queries', () => {
	let db: Db;
	const insert = async (table: string, row: Record<string, unknown>) => {
		const keys = Object.keys(row);
		await db
			.prepare(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?')})`)
			.run(...Object.values(row));
	};
	const user = async (over: Record<string, unknown> = {}) => {
		const id = 'u_' + randomUUID();
		const handle = id.slice(2, 22);
		const base = { id, handle, display_name: 'T', kind: 'human', avatar_color: '#fff' };
		await insert('users', { ...base, created_at: ago(9999), ...over });
		return id;
	};
	const post = async (author: string, hours: number) => {
		const id = 'p_' + randomUUID();
		await insert('posts', { id, author_id: author, body: id, created_at: ago(hours) });
		return id;
	};
	const track = async (artist: string, hours: number) => {
		const id = 't_' + randomUUID();
		await insert('tracks', {
			id,
			artist_id: artist,
			title: id,
			audio_key: id,
			audio_mime: 'audio/wav',
			audio_bytes: 1,
			waveform: '[]',
			created_at: ago(hours)
		});
		return id;
	};
	const scene = async (name: string) => {
		await insert('scenes', { id: name, slug: name, name, description: '', created_at: ago(999) });
		return name;
	};
	const find = async (id: string, viewer: string | null = null) =>
		(await rankForYouFeed(db, viewer, NOW)).find((r) => r.candidate.id === id)!;

	beforeAll(async () => {
		db = await createTestDb();
	});

	it('a follow counts only within the stated time after publishing', async () => {
		const [creator, fan] = [await user(), await user()];
		const inTime = await post(creator, FYP.followWindowHours + 9);
		const tooOld = await post(creator, FYP.followWindowHours + 11);
		const afterwards = await post(creator, 5);
		await insert('follows', { follower_id: fan, followee_id: creator, created_at: ago(10) });
		expect((await find(inTime)).parts.velocity).toBeGreaterThan(0);
		expect((await find(tooOld)).parts.velocity).toBe(0);
		expect((await find(afterwards)).parts.velocity).toBe(0);
	});

	it('earlier responses connect you to a creator for the stated number of days', async () => {
		const [creator, viewer] = [await user(), await user()];
		const [seen, other] = [await post(creator, 9000), await post(creator, 3)];
		const respond = (days: number) =>
			insert('echoes', { post_id: seen, user_id: viewer, created_at: ago(24 * days) });
		await respond(FYP.interactionDays + 1);
		expect((await find(other, viewer)).parts.affinity).toBe(0);
		await db.prepare('DELETE FROM echoes WHERE user_id = ?').run(viewer);
		await respond(FYP.interactionDays - 1);
		expect((await find(other, viewer)).parts.affinity).toBeCloseTo(FYP.affinity.interaction);
	});

	it('a signed-in play counts a little, a signed-out play does not', async () => {
		const id = await track(await user(), 2);
		await recordPlay(db, id, null, NOW - HOUR);
		expect((await find(id)).parts.velocity).toBe(0);
		await recordPlay(db, id, await user(), NOW - HOUR);
		const { velocity } = (await find(id)).parts;
		expect(velocity).toBeGreaterThan(0);
		await insert('track_likes', { track_id: id, user_id: await user(), created_at: ago(1) });
		expect((await find(id)).parts.velocity).toBeGreaterThan(2 * velocity);
	});

	it('looks at no more than the stated number of newest posts', async () => {
		const creator = await user();
		const oldest = await post(creator, 9998);
		expect(await find(oldest)).toBeDefined();
		await db
			.prepare(
				`INSERT INTO posts (id, author_id, body, created_at)
				 SELECT 'many_' || i, ?::text, 'many ' || i, ?::text FROM generate_series(1, ?::int) i`
			)
			.run(creator, ago(1), FYP.pools.post.newest);
		const ranked = await rankForYouFeed(db, null, NOW);
		expect(ranked.map((r) => r.candidate.id)).not.toContain(oldest);
		expect(ranked.filter((r) => r.candidate.type === 'post').length).toBeLessThanOrEqual(
			FYP.pools.post.newest + FYP.pools.post.active
		);
	});

	it('charts add up the stated points, newest first on a tie', async () => {
		const artist = await user();
		const [reposted, liked, older, newer] = [
			await track(artist, 9),
			await track(artist, 8),
			await track(artist, 7),
			await track(artist, 6)
		];
		await insert('track_reposts', { track_id: reposted, user_id: artist, created_at: ago(5000) });
		await insert('track_likes', { track_id: liked, user_id: artist, created_at: ago(1) });
		await insert('track_comments', {
			id: 'c1',
			track_id: liked,
			user_id: artist,
			body: 'x',
			timestamp_seconds: 0,
			created_at: ago(1)
		});
		const ids = (await listTracks(db, { sort: 'charts' })).map((t) => t.id);
		expect(ids.filter((id) => [reposted, liked, older, newer].includes(id))).toEqual([
			reposted,
			liked,
			newer,
			older
		]);
	});

	it('scenes go by members and then name, rooms live first and then by start', async () => {
		for (const name of ['b-scene', 'a-scene', 'big-scene']) await scene(name);
		const member = await user();
		await insert('scene_members', {
			scene_id: 'big-scene',
			user_id: member,
			created_at: ago(1)
		});
		expect((await listScenes(db)).map((s) => s.slug)).toEqual(['big-scene', 'a-scene', 'b-scene']);
		const room = (slug: string, status: string, hours: number) =>
			insert('rooms', {
				id: slug,
				slug,
				title: slug,
				description: '',
				host_id: member,
				starts_at: ago(hours),
				status,
				created_at: ago(99)
			});
		await room('later', 'upcoming', -9);
		await room('sooner', 'upcoming', -2);
		await room('live', 'live', 1);
		expect((await listRooms(db)).map((r) => r.slug)).toEqual(['live', 'sooner', 'later']);
	});
});
