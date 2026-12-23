import { describe, expect, it } from 'vitest';
import {
	emptyViewer,
	exploreRoll,
	FYP,
	rankForYou,
	scoreCandidates,
	type Candidate,
	type Engagement,
	type EngagementType
} from '../src/lib/server/fypRank';

const HOUR = 3_600_000;
const NOW = Date.parse('2026-12-20T20:00:00.000Z');
const viewer = emptyViewer('viewer');

function item(id: string, over: Partial<Candidate> = {}, hoursAgo = 4): Candidate {
	const author = over.authorId ?? `author_${id}`;
	return {
		type: 'post',
		id,
		authorId: author,
		creator: author,
		createdAt: NOW - hoursAgo * HOUR,
		freshAt: NOW - hoursAgo * HOUR,
		sceneId: null,
		tags: [],
		text: `text ${id}`,
		engagements: [],
		impressions: 0,
		completes: 0,
		skips: 0,
		reporters: 0,
		...over
	};
}

function by(type: EngagementType, count: number, hoursAgo = 1, accountAgeHours = 999) {
	return Array.from({ length: count }, (_, i): Engagement => ({
		type,
		actor: `${type}_${i}`,
		at: NOW - hoursAgo * HOUR,
		actorCreatedAt: NOW - (hoursAgo + accountAgeHours) * HOUR
	}));
}

const part = (
	c: Candidate,
	name: 'velocity' | 'freshness' | 'exploration' | 'listening' | 'guard'
) => scoreCandidates([c], viewer, NOW)[0].parts[name];

describe('For You scoring', () => {
	it('decays engagement over time and normalizes by exposure and age', () => {
		const recent = part(item('a', { engagements: by('echo', 4) }), 'velocity');
		expect(recent).toBeGreaterThan(part(item('a', { engagements: by('echo', 4, 48) }), 'velocity'));
		expect(recent).toBeGreaterThan(
			part(item('a', { engagements: by('echo', 4), impressions: 200 }), 'velocity')
		);
		expect(recent).toBeGreaterThan(part(item('a', { engagements: by('echo', 4) }, 60), 'velocity'));
	});

	it('caps what one person or brand-new accounts can add', () => {
		const one = by('echo', 1)[0];
		const everything = (['echo', 'save', 'reply', 'follow'] as const).map((type) => ({
			...one,
			type
		}));
		const repeated = Array.from({ length: 50 }, () => one);
		expect(part(item('a', { engagements: repeated }), 'velocity')).toBe(
			part(item('a', { engagements: [one] }), 'velocity')
		);
		expect(part(item('a', { engagements: everything }), 'velocity')).toBeLessThan(
			part(item('a', { engagements: by('echo', 2) }), 'velocity')
		);
		expect(part(item('a', { engagements: by('echo', 4, 1, 2) }), 'velocity')).toBeLessThan(
			part(item('a', { engagements: by('echo', 4) }), 'velocity')
		);
	});

	it('halves freshness on schedule and treats upcoming rooms by distance', () => {
		expect(part(item('a', {}, FYP.freshnessHalfLifeHours), 'freshness')).toBeCloseTo(0.5);
		const room = item('r', { type: 'room', freshAt: NOW + FYP.freshnessHalfLifeHours * HOUR });
		expect(part(room, 'freshness')).toBeCloseTo(0.5);
	});

	it('rewards finished tracks, penalizes skipped ones, and stays neutral without listens', () => {
		const track = (completes: number, skips: number) =>
			part(item('t', { type: 'track', completes, skips }), 'listening');
		expect(track(0, 0)).toBe(0);
		expect(track(20, 2)).toBeGreaterThan(track(1, 0));
		expect(track(2, 20)).toBeLessThan(0);
	});

	it('explains friends, scenes and tags', () => {
		const close = {
			...emptyViewer('viewer'),
			friends: new Set(['pal']),
			scenes: new Set(['s1']),
			tags: new Map([['dub', 3]])
		};
		const reasons = Object.fromEntries(
			scoreCandidates(
				[
					item('friend', { authorId: 'pal' }),
					item('scene', { sceneId: 's1' }),
					item('tag', { tags: ['dub'] })
				],
				close,
				NOW
			).map((r) => [r.candidate.id, r.reasons[0]])
		);
		expect(reasons).toEqual({
			friend: 'From a friend',
			scene: 'From a scene you joined',
			tag: 'You have interacted with #dub'
		});
	});
});

describe('For You exploration', () => {
	it('is stable per viewer and UTC day, and changes with either', () => {
		const roll = exploreRoll('viewer', NOW, 'post:a');
		expect(exploreRoll('viewer', NOW + HOUR, 'post:a')).toBe(roll);
		expect(exploreRoll('viewer', NOW + 24 * HOUR, 'post:a')).not.toBe(roll);
		expect(exploreRoll('other', NOW, 'post:a')).not.toBe(roll);
		expect(roll).toBeGreaterThanOrEqual(0);
		expect(roll).toBeLessThan(1);
	});

	it('shrinks for items that were already widely shown', () => {
		expect(part(item('a', { impressions: 500 }), 'exploration')).toBeLessThan(
			part(item('a'), 'exploration')
		);
	});

	it('reserves every fifth slot for creators outside the circle', () => {
		const friends = Array.from({ length: 12 }, (_, i) => item(`f${i}`, { authorId: `pal${i}` }));
		const strangers = Array.from({ length: 3 }, (_, i) => item(`x${i}`, {}, 200));
		const close = {
			...emptyViewer('viewer'),
			friends: new Set(friends.map((f) => f.authorId!))
		};
		const ranked = rankForYou([...friends, ...strangers], close, NOW);
		const slots = ranked.flatMap((r, i) => (r.discovery ? [i] : []));
		expect(slots).toEqual([4, 9, 14]);
		expect(ranked[4].candidate.id).toMatch(/^x/);
		expect(ranked[4].reasons[0]).toContain('Discovery slot');
	});
});

describe('For You diversity', () => {
	const others = Array.from({ length: 30 }, (_, i) => item(`o${i}`, {}, 40));
	const prolific = Array.from({ length: 5 }, (_, i) =>
		item(`star${i}`, { authorId: 'star', engagements: by('echo', 20) }, 1 + i)
	);

	it('spaces out a creator and caps them at two per twenty items', () => {
		const ranked = rankForYou([...prolific, ...others], viewer, NOW);
		const spots = ranked.flatMap((r, i) => (r.candidate.creator === 'star' ? [i] : []));
		expect(spots[0]).toBe(0);
		expect(spots.filter((i) => i < FYP.authorWindow)).toHaveLength(2);
		for (let i = 1; i < spots.length; i++) {
			expect(spots[i] - spots[i - 1]).toBeGreaterThan(FYP.authorGap);
		}
		expect(ranked).toHaveLength(35);
	});

	it('still returns everything when only one creator exists', () => {
		expect(rankForYou(prolific, viewer, NOW)).toHaveLength(5);
	});
});

describe('For You guards', () => {
	it('drops repeats by one creator and halves copies by others', () => {
		const text = 'Buy my brand new mixtape tonight';
		const scored = scoreCandidates(
			[
				item('first', { authorId: 'a', text }, 5),
				item('again', { authorId: 'a', text: `${text}!!! https://x.test` }, 4),
				item('copy', { authorId: 'b', text }, 3)
			],
			viewer,
			NOW
		);
		expect(Object.fromEntries(scored.map((r) => [r.candidate.id, r.parts.guard]))).toEqual({
			first: 1,
			copy: 0.5
		});
	});

	it('does not treat short greetings as copies', () => {
		const scored = scoreCandidates(
			[item('a', { text: 'gm' }), item('b', { text: 'gm' })],
			viewer,
			NOW
		);
		expect(scored.every((r) => r.parts.guard === 1)).toBe(true);
	});

	it('dampens pile-ons, link spam, flooding and widely reported items', () => {
		expect(part(item('a', { engagements: by('reply', 9) }), 'guard')).toBe(0.6);
		const healthy = [...by('reply', 9), ...by('echo', 4)];
		expect(part(item('a', { engagements: healthy }), 'guard')).toBe(1);
		expect(part(item('a', { text: 'http://a '.repeat(4) }), 'guard')).toBe(0.7);
		expect(part(item('a', { reporters: 2 }), 'guard')).toBe(1);
		expect(part(item('a', { reporters: 3 }), 'guard')).toBe(0.5);
		const flood = Array.from({ length: 7 }, (_, i) => item(`n${i}`, { authorId: 'a' }, 7 - i));
		const guards = scoreCandidates(flood, viewer, NOW).filter((r) => r.parts.guard < 1);
		expect(guards.map((r) => r.candidate.id).sort()).toEqual(['n5', 'n6']);
	});
});

describe('For You determinism', () => {
	it('ignores input order', () => {
		const pool = Array.from({ length: 40 }, (_, i) =>
			item(`p${i}`, { authorId: `a${i % 7}`, engagements: by('save', i % 5) }, i % 9)
		);
		const keys = (list: Candidate[]) => rankForYou(list, viewer, NOW).map((r) => r.key);
		expect(keys([...pool].reverse())).toEqual(keys(pool));
	});
});
