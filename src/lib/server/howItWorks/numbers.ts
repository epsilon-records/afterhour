import { PLAY_OUTCOME } from '$lib/player';
import type { Locale } from '$lib/i18n';
import { SNAPSHOT_HOURS } from '../cursor';
import { SIGNAL_RETENTION_DAYS, SIGNAL_WINDOW_DAYS } from '../feedSignals';
import { FOR_YOU_PAGE_SIZE } from '../fyp';
import { emptyViewer, FYP, scoreCandidates, type Candidate } from '../fypRank';
import { CHART_POINTS } from '../music';
import { evaluateSignalAward, SIGNAL_FORMULA, type SignalKind } from '../signal';

/**
 * Every number on /how-it-works. The texts contain no digits of their own, so a changed constant
 * changes the page. The anti-spam limits are left out on purpose: never add them here.
 */
export const NUMBERS = {
	signal: SIGNAL_FORMULA,
	fyp: FYP,
	charts: CHART_POINTS,
	play: PLAY_OUTCOME,
	windowDays: SIGNAL_WINDOW_DAYS,
	retentionDays: SIGNAL_RETENTION_DAYS,
	pageSize: FOR_YOU_PAGE_SIZE,
	snapshotHours: SNAPSHOT_HOURS
} as const;

/** What `count` events of one kind in a row earn, by the real formula. */
function earned(kind: SignalKind, count: number, sameOwner = false): number {
	let events = 0;
	let points = 0;
	for (let i = 0; i < count; i++) {
		const award = evaluateSignalAward({
			kind,
			recipientId: 'mira',
			actorId: kind.endsWith('_received') ? 'someone' : 'mira',
			recentSameKindCount: events,
			sameOwner
		}).points;
		points += award;
		if (award) events++;
	}
	return points;
}

/** A day in the life of Mira, used as the Signal example. */
export function signalExample() {
	const posts = SIGNAL_FORMULA.dailyEventCaps.post_created + 1;
	const replies = 2;
	const echoes = SIGNAL_FORMULA.dailyEventCaps.echo_received + 2;
	const saves = 1;
	const points = {
		posts: earned('post_created', posts),
		replies: earned('reply_created', replies),
		ownReply: earned('reply_created', 1, true),
		echoes: earned('echo_received', echoes),
		saves: earned('save_received', saves),
		ownAgent: earned('save_received', 1, true),
		undone: -SIGNAL_FORMULA.weights.echo_received
	};
	const total = Object.values(points).reduce((sum, value) => sum + value, 0);
	return { posts, replies, echoes, saves, points, total, afterRedo: total - points.undone };
}

const HOUR = 60 * 60 * 1000;

/** Two items scored by the real ranker, used as the For You example. */
export function forYouExample() {
	const now = Date.UTC(2026, 11, 20, 20);
	const facts = {
		post: { ageHours: 12, saves: 1, hoursAgo: 2 },
		track: { ageHours: 6, people: 5, hoursAgo: 3, shown: 40, finished: 12, skipped: 4 }
	};
	const base = (type: 'post' | 'track', creator: string, ageHours: number): Candidate => ({
		type,
		id: 'example',
		authorId: creator,
		creator,
		createdAt: now - ageHours * HOUR,
		freshAt: now - ageHours * HOUR,
		sceneId: null,
		tags: [],
		text: '',
		engagements: [],
		impressions: 0,
		completes: 0,
		skips: 0,
		reporters: 0
	});
	const by = (type: 'save' | 'track_like' | 'track_repost', person: number, hoursAgo: number) => ({
		type,
		actor: `person-${person}`,
		at: now - hoursAgo * HOUR,
		actorCreatedAt: 0
	});
	const { post, track } = facts;
	const scored = scoreCandidates(
		[
			{
				...base('post', 'friend', post.ageHours),
				engagements: Array.from({ length: post.saves }, (_, i) => by('save', i, post.hoursAgo))
			},
			{
				...base('track', 'stranger', track.ageHours),
				engagements: Array.from({ length: track.people }, (_, i) => [
					by('track_like', i, track.hoursAgo),
					by('track_repost', i, track.hoursAgo)
				]).flat(),
				impressions: track.shown,
				completes: track.finished,
				skips: track.skipped
			}
		],
		{ ...emptyViewer('example'), friends: new Set(['friend']) },
		now
	);
	const result = (type: 'post' | 'track') => {
		const { parts, score } = scored.find((r) => r.candidate.type === type)!;
		const w = FYP.weights;
		return {
			velocity: w.velocity * parts.velocity,
			affinity: w.affinity * parts.affinity,
			freshness: w.freshness * parts.freshness,
			exploration: w.exploration * parts.exploration,
			listening: w.listening * parts.listening,
			total: score
		};
	};
	return { facts, post: result('post'), track: result('track') };
}

/** The exact formulas, with the words of each language filled in. */
export const FORMULAS = {
	response: (w: { points: string; shown: string; age: string; result: string }, n: Format) =>
		`${w.result} = ${w.points} ÷ √((1 + ${w.shown} ÷ ${n(FYP.exposureScale)}) × (1 + ${w.age} ÷ ${n(FYP.ageScaleHours)}))`,
	squash: (result: string, n: Format) => `${result} ÷ (${result} + ${n(FYP.velocityMidpoint)})`,
	connection: (w: { first: string; second: string }) => `1 − (1 − ${w.first}) × (1 − ${w.second})`,
	chance: (w: { chance: string; shown: string }, n: Format) =>
		`${w.chance} ÷ √(1 + ${w.shown} ÷ ${n(FYP.exposureScale)})`,
	listening: (w: { finished: string; skipped: string }, n: Format) =>
		`(${w.finished} − ${w.skipped}) ÷ (${w.finished} + ${w.skipped} + ${n(FYP.listeningPrior)})`
};

export type Format = (value: number) => string;

export function formats(locale: Locale) {
	const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 });
	const score = new Intl.NumberFormat(locale, {
		minimumFractionDigits: 1,
		maximumFractionDigits: 1
	});
	const percent = new Intl.NumberFormat(locale, { style: 'percent' });
	return {
		n: (value: number) => number.format(value),
		/** A weight or a part of a score, as points out of a hundred. */
		of100: (value: number) => number.format(Math.round(value * 100)),
		score: (value: number) => score.format(value * 100),
		percent: (value: number) => percent.format(value)
	};
}
