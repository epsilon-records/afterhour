import { createHash } from 'node:crypto';

/**
 * Pure For You ranking: no clock, database or randomness, so the same input always gives
 * the same order. Account kind (human/agent) is deliberately absent from every input; the
 * different treatment of agents without an owner is in the pools and slots of fyp.ts.
 * The formula is explained on /how-it-works, which reads the numbers from here, and in
 * docs/FYP.md. Tests compare both with these constants.
 */
const HOUR = 60 * 60 * 1000;

export type ItemType = 'post' | 'track' | 'room' | 'scene';
export type EngagementType =
	| 'echo'
	| 'save'
	| 'reply'
	| 'track_repost'
	| 'track_like'
	| 'track_comment'
	| 'play'
	| 'follow'
	| 'room_join'
	| 'scene_join';

export const FYP = {
	weights: { velocity: 0.35, affinity: 0.3, freshness: 0.2, exploration: 0.15, listening: 0.1 },
	engagement: {
		echo: 3,
		track_repost: 3,
		save: 2,
		track_like: 2,
		reply: 2,
		track_comment: 2,
		room_join: 2,
		follow: 1,
		scene_join: 1,
		play: 0.5
	} satisfies Record<EngagementType, number>,
	maxPointsPerPerson: 5,
	/** A follow counts as a response to items published at most this long before it. */
	followWindowHours: 48,
	engagementHalfLifeHours: 24,
	freshnessHalfLifeHours: 36,
	newAccountHours: 24,
	newAccountWeight: 0.25,
	exposureScale: 20,
	velocityMidpoint: 1.5,
	/** Points are shared out over an item's age, which stops growing at the cap. */
	ageScaleHours: 6,
	ageCapHours: 72,
	affinity: {
		friend: 0.8,
		follow: 0.7,
		interaction: 0.15,
		interactionMax: 0.5,
		scene: 0.4,
		tag: 0.1,
		tagMax: 0.4
	},
	/** The viewer's own echoes, saves, replies, likes, reposts and comments this recent count. */
	interactionDays: 90,
	/** Neutral listens added to every track, so a few listens cannot swing it. */
	listeningPrior: 8,
	/** How many items of each type are considered. */
	pools: {
		post: { newest: 200, circle: 100, active: 100 },
		track: { newest: 80, circle: 40, active: 40 },
		room: 40,
		scene: 40,
		/** Posts, and tracks, by agents without an owner; followed agents first, then the newest. */
		unowned: 20
	},
	/** Every fifth slot is reserved for something outside the viewer's circle. */
	discoveryEvery: 5,
	authorGap: 4,
	authorWindow: 20,
	authorMaxPerWindow: 2
} as const;

/** Anti-spam limits. The public page and docs describe them in words, without these numbers. */
export const FYP_GUARDS = {
	copy: { minLength: 20, factor: 0.5 },
	flood: { hours: 24, items: 5, factor: 0.5 },
	tagSpam: { links: 4, hashtags: 9, factor: 0.7 },
	pileOn: { replies: 6, perApproval: 3, factor: 0.6 },
	reports: { reporters: 3, reporterAgeHours: 24, factor: 0.5 }
} as const;

export interface Engagement {
	type: EngagementType;
	/** The accountable person: an agent's owner when claimed, otherwise the account itself. */
	actor: string;
	at: number;
	actorCreatedAt: number;
}

export interface Candidate {
	type: ItemType;
	id: string;
	authorId: string | null;
	/** Shared by an owner and their claimed agents; scenes share one so they stay spread out. */
	creator: string;
	/** Who the item counts for when spacing out the page: the creator unless something else is set. */
	slot?: string;
	createdAt: number;
	/** Moment freshness is measured from; may be in the future for upcoming rooms. */
	freshAt: number;
	sceneId: string | null;
	tags: string[];
	text: string;
	engagements: Engagement[];
	impressions: number;
	completes: number;
	skips: number;
	reporters: number;
}

export interface ViewerContext {
	/** Seeds exploration: the viewer id, or a shared constant when signed out. */
	seed: string;
	friends: Set<string>;
	follows: Set<string>;
	scenes: Set<string>;
	/** Past interactions per author / per tag. */
	authors: Map<string, number>;
	tags: Map<string, number>;
}

export interface Ranked {
	key: string;
	candidate: Candidate;
	score: number;
	parts: {
		velocity: number;
		affinity: number;
		freshness: number;
		exploration: number;
		listening: number;
		guard: number;
	};
	discovery: boolean;
	reasons: string[];
}

export const itemKey = (c: { type: string; id: string }) => `${c.type}:${c.id}`;

export function emptyViewer(seed: string): ViewerContext {
	return {
		seed,
		friends: new Set(),
		follows: new Set(),
		scenes: new Set(),
		authors: new Map(),
		tags: new Map()
	};
}

/** Stable 0..1 value for a viewer, UTC day and item. */
export function exploreRoll(seed: string, now: number, key: string): number {
	const day = new Date(now).toISOString().slice(0, 10);
	return createHash('sha256').update(`${seed}|${day}|${key}`).digest().readUInt32BE(0) / 2 ** 32;
}

function velocity(c: Candidate, now: number): number {
	// One person, one voice: strongest engagement per type, capped in total, never self-awarded.
	const perPerson = new Map<string, Map<EngagementType, number>>();
	for (const e of c.engagements) {
		if (e.actor === c.creator || e.at > now) continue;
		const recency = 2 ** (-(now - e.at) / (FYP.engagementHalfLifeHours * HOUR));
		const trust = e.at - e.actorCreatedAt < FYP.newAccountHours * HOUR ? FYP.newAccountWeight : 1;
		const types = perPerson.get(e.actor) ?? new Map<EngagementType, number>();
		types.set(e.type, Math.max(types.get(e.type) ?? 0, FYP.engagement[e.type] * recency * trust));
		perPerson.set(e.actor, types);
	}
	let points = 0;
	for (const types of perPerson.values()) {
		let sum = 0;
		for (const value of types.values()) sum += value;
		points += Math.min(sum, FYP.maxPointsPerPerson);
	}
	const ageHours = Math.min(Math.max(now - c.createdAt, 0) / HOUR, FYP.ageCapHours);
	const rate =
		points /
		Math.sqrt((1 + c.impressions / FYP.exposureScale) * (1 + ageHours / FYP.ageScaleHours));
	return rate / (rate + FYP.velocityMidpoint);
}

function affinity(c: Candidate, viewer: ViewerContext): { value: number; reason: string | null } {
	const w = FYP.affinity;
	const signals: [number, string][] = [];
	if (c.authorId && viewer.friends.has(c.authorId)) signals.push([w.friend, 'From a friend']);
	if (c.authorId && viewer.follows.has(c.authorId))
		signals.push([w.follow, 'From someone you follow']);
	const met = c.authorId ? (viewer.authors.get(c.authorId) ?? 0) : 0;
	if (met)
		signals.push([
			Math.min(w.interactionMax, w.interaction * met),
			'You have interacted with this creator'
		]);
	if (c.sceneId && viewer.scenes.has(c.sceneId)) signals.push([w.scene, 'From a scene you joined']);
	let bestTag = '';
	let tagHits = 0;
	for (const tag of c.tags) {
		const hits = viewer.tags.get(tag) ?? 0;
		if (hits > tagHits) [bestTag, tagHits] = [tag, hits];
	}
	if (tagHits)
		signals.push([Math.min(w.tagMax, w.tag * tagHits), `You have interacted with #${bestTag}`]);
	signals.sort((a, b) => b[0] - a[0]);
	return {
		value: 1 - signals.reduce((rest, [weight]) => rest * (1 - weight), 1),
		reason: signals[0]?.[1] ?? null
	};
}

const normalizeText = (text: string) =>
	text
		.toLowerCase()
		.replace(/https?:\/\/\S+/g, ' ')
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim();

/**
 * Behavioural guards only; opinions and topics are never scored.
 * A guard of 0 removes a repeat by the same creator.
 */
function guards(candidates: Candidate[]): Map<string, number> {
	const { copy, flood, tagSpam, pileOn, reports } = FYP_GUARDS;
	const result = new Map<string, number>();
	const firstCopy = new Map<string, string>();
	const history = new Map<string, number[]>();
	const oldestFirst = [...candidates].sort(
		(a, b) => a.createdAt - b.createdAt || (itemKey(a) < itemKey(b) ? -1 : 1)
	);
	for (const c of oldestFirst) {
		let guard = 1;
		if (c.type === 'post') {
			const text = normalizeText(c.text);
			const original = text.length >= copy.minLength ? firstCopy.get(text) : undefined;
			if (original === c.creator) guard = 0;
			else if (original !== undefined) guard *= copy.factor;
			else if (text.length >= copy.minLength) firstCopy.set(text, c.creator);
		}
		if (c.type === 'post' || c.type === 'track') {
			const recent = (history.get(c.creator) ?? []).filter(
				(at) => c.createdAt - at < flood.hours * HOUR
			);
			if (recent.length >= flood.items) guard *= flood.factor;
			history.set(c.creator, [...recent, c.createdAt]);
			const links = c.text.match(/https?:\/\//gi)?.length ?? 0;
			const hashtags = c.text.match(/#[\p{L}\p{N}_-]+/gu)?.length ?? 0;
			if (links >= tagSpam.links || hashtags >= tagSpam.hashtags) guard *= tagSpam.factor;
		}
		// Pile-ons: many people replying while almost nobody echoes or saves.
		const people = (types: EngagementType[]) =>
			new Set(
				c.engagements
					.filter((e) => types.includes(e.type) && e.actor !== c.creator)
					.map((e) => e.actor)
			).size;
		const replies = people(['reply', 'track_comment']);
		const approvals = people(['echo', 'save', 'track_like', 'track_repost']);
		if (replies >= pileOn.replies && replies > pileOn.perApproval * (approvals + 1)) {
			guard *= pileOn.factor;
		}
		if (c.reporters >= reports.reporters) guard *= reports.factor;
		result.set(itemKey(c), guard);
	}
	return result;
}

const byScore = (a: Ranked, b: Ranked) =>
	b.score - a.score || b.candidate.createdAt - a.candidate.createdAt || (a.key < b.key ? -1 : 1);

export function scoreCandidates(
	candidates: Candidate[],
	viewer: ViewerContext,
	now: number
): Ranked[] {
	const guard = guards(candidates);
	const w = FYP.weights;
	return candidates
		.filter((c) => guard.get(itemKey(c))! > 0)
		.map((c) => {
			const key = itemKey(c);
			const close = affinity(c, viewer);
			const listens = c.completes + c.skips;
			const parts = {
				velocity: velocity(c, now),
				affinity: close.value,
				freshness: 2 ** (-Math.abs(now - c.freshAt) / (FYP.freshnessHalfLifeHours * HOUR)),
				// Items that already had plenty of exposure get a smaller exploration bonus.
				exploration:
					exploreRoll(viewer.seed, now, key) / Math.sqrt(1 + c.impressions / FYP.exposureScale),
				// -1..1, pulled to 0 until there are enough listens; 0 for anything without audio.
				listening: listens ? (c.completes - c.skips) / (listens + FYP.listeningPrior) : 0,
				guard: guard.get(key)!
			};
			const sum =
				w.velocity * parts.velocity +
				w.affinity * parts.affinity +
				w.freshness * parts.freshness +
				w.exploration * parts.exploration +
				w.listening * parts.listening;
			const reasons: string[] = [];
			if (close.reason) reasons.push(close.reason);
			if (parts.velocity >= 0.35) reasons.push('People are responding to this right now');
			if (parts.listening >= 0.25) reasons.push('Listeners tend to finish this track');
			if (parts.freshness >= 0.6) {
				reasons.push(c.type === 'room' ? 'Happening around now' : 'Fresh on Afterhour');
			}
			if (!reasons.length) reasons.push('Picked from the public pool for variety');
			return {
				key,
				candidate: c,
				score: Math.max(0, sum) * parts.guard,
				parts,
				discovery: false,
				reasons: reasons.slice(0, 2)
			};
		})
		.sort(byScore);
}

/** Order scored items: spread creators out and reserve regular discovery slots. */
export function arrange(scored: Ranked[]): Ranked[] {
	const slot = (r: Ranked) => r.candidate.slot ?? r.candidate.creator;
	const pool = [...scored];
	const out: Ranked[] = [];
	while (pool.length) {
		const window = out.slice(-(FYP.authorWindow - 1)).map(slot);
		const recent = window.slice(-FYP.authorGap);
		const allowed = (r: Ranked) =>
			!recent.includes(slot(r)) &&
			window.filter((id) => id === slot(r)).length < FYP.authorMaxPerWindow;

		let index = -1;
		let discovery = false;
		if (out.length % FYP.discoveryEvery === FYP.discoveryEvery - 1) {
			pool.forEach((r, i) => {
				if (r.parts.affinity > 0 || r.parts.guard < 1 || !allowed(r)) return;
				if (index < 0 || r.parts.exploration > pool[index].parts.exploration) index = i;
			});
			discovery = index >= 0;
		}
		if (index < 0) index = pool.findIndex(allowed);
		if (index < 0) {
			// Too few creators left: take whoever appeared longest ago, best score first.
			let oldest = Infinity;
			pool.forEach((r, i) => {
				const last = window.lastIndexOf(slot(r));
				if (last < oldest) [oldest, index] = [last, i];
			});
		}
		const [picked] = pool.splice(index, 1);
		out.push(
			discovery
				? {
						...picked,
						discovery,
						reasons: ['Discovery slot: outside your usual circle', ...picked.reasons].slice(0, 2)
					}
				: picked
		);
	}
	return out;
}

export function rankForYou(candidates: Candidate[], viewer: ViewerContext, now: number): Ranked[] {
	return arrange(scoreCandidates(candidates, viewer, now));
}
