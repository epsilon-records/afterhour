import { readdirSync, readFileSync } from 'node:fs';
import type { ComponentProps } from 'svelte';
import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import type { Block, HowItWorksPage } from '../src/lib/howItWorks';
import { SUPPORTED_LOCALES, type Locale } from '../src/lib/i18n';
import { PLAY_OUTCOME } from '../src/lib/player';
import { SNAPSHOT_HOURS } from '../src/lib/server/cursor';
import { SIGNAL_RETENTION_DAYS, SIGNAL_WINDOW_DAYS } from '../src/lib/server/feedSignals';
import { FOR_YOU_PAGE_SIZE } from '../src/lib/server/fyp';
import { FYP } from '../src/lib/server/fypRank';
import { HOW_IT_WORKS } from '../src/lib/server/howItWorks';
import { forYouExample, signalExample } from '../src/lib/server/howItWorks/numbers';
import { CHART_POINTS } from '../src/lib/server/music';
import { SIGNAL_FORMULA } from '../src/lib/server/signal';
import { load } from '../src/routes/how-it-works/+page.server';
import Page from '../src/routes/how-it-works/+page.svelte';

const TEXTS = new URL('../src/lib/server/howItWorks/', import.meta.url);
const NUMBER = /\d+(?:[.,]\d+)?/g;

async function html(locale: Locale): Promise<string> {
	const data = await load({
		locals: { locale },
		url: new URL('https://afterhour.test/how-it-works')
	} as unknown as Parameters<typeof load>[0]);
	const props = { data: { ...data, sourceUrl: 'https://github.com/epsilon-records/afterhour' } };
	return render(Page, { props: props as unknown as ComponentProps<typeof Page> }).body;
}

const sections = (page: HowItWorksPage) => page.parts.flatMap((part) => part.sections);
const flat = (blocks: Block[]): Block[] =>
	blocks.flatMap((b) => (typeof b === 'object' && 'example' in b ? flat(b.example.blocks) : [b]));
const strings = (value: unknown): string[] =>
	typeof value === 'string'
		? [value]
		: value && typeof value === 'object'
			? Object.values(value).flatMap(strings)
			: [];
const section = (id: string, locale: Locale = 'en') =>
	sections(HOW_IT_WORKS[locale]).find((s) => s.id === id)!;
const tableRows = (id: string) =>
	flat(section(id).blocks).flatMap((b) =>
		typeof b === 'object' && 'table' in b ? b.table.rows : []
	);
const text = (id: string) => strings(section(id).blocks).join('\n');
const of100 = (value: number) => String(Math.round(value * 100));
const percent = (value: number) => `${Math.round(value * 100)}%`;

describe('/how-it-works numbers come from the code', () => {
	it('has no number typed into a text', () => {
		for (const name of readdirSync(TEXTS).filter((file) => /^(en|nl|de)\.ts$/.test(file))) {
			let source = readFileSync(new URL(name, TEXTS), 'utf8');
			// Take out the calculations; what is left is text and structure.
			for (let old = ''; old !== source;)
				[old, source] = [source, source.replace(/\$\{[^{}]*\}/g, '')];
			source = source.replace(/\$\{[\s\S]*?\}, n\)\}/g, '').replace(/^const .*$/gm, '');
			// \b skips digits inside a helper's name, such as of100.
			expect(source.match(/\b\d+/g), name).toBeNull();
		}
	});

	it('shows the Signal points and caps in the right rows', () => {
		const kinds = [
			'agent_registered',
			'post_created',
			'reply_created',
			'echo_received',
			'save_received',
			'wall_post_received'
		] as const;
		expect([...kinds].sort()).toEqual(Object.keys(SIGNAL_FORMULA.weights).sort());
		expect(tableRows('signal-earn').map((row) => row.slice(2))).toEqual(
			kinds.map((kind) => [
				String(SIGNAL_FORMULA.weights[kind]),
				String(SIGNAL_FORMULA.dailyEventCaps[kind])
			])
		);
		expect(text('signal-earn')).toContain(`past ${SIGNAL_FORMULA.windowHours} hours`);
	});

	it('shows every For You weight in the right row', () => {
		const w = FYP.weights;
		expect(tableRows('fy-weights').map((row) => row[1])).toEqual([
			of100(w.velocity),
			of100(w.affinity),
			of100(w.freshness),
			of100(w.exploration),
			`${of100(w.listening)}, up or down`
		]);
		const e = FYP.engagement;
		const order = [
			'echo',
			'track_repost',
			'save',
			'track_like',
			'reply',
			'track_comment',
			'room_join',
			'follow',
			'scene_join',
			'play'
		] as const;
		expect([...order].sort()).toEqual(Object.keys(e).sort());
		expect(tableRows('fy-responses').map((row) => row[1])).toEqual(order.map((k) => String(e[k])));
		const a = FYP.affinity;
		expect(tableRows('fy-connection').map((row) => row[1])).toEqual([
			percent(a.friend),
			percent(a.follow),
			`${percent(a.interaction)} each time, up to ${percent(a.interactionMax)}`,
			percent(a.scene),
			`${percent(a.tag)} each time, up to ${percent(a.tagMax)}`
		]);
		const { post, track } = FYP.pools;
		expect(tableRows('fy-pool').map((row) => row.slice(1))).toEqual(
			[post, track].map((p) => [p.newest, p.circle, p.active].map(String))
		);
	});

	it('shows the other For You and chart numbers', () => {
		const expected: Record<string, string[]> = {
			'fy-pool': [
				`past ${SIGNAL_WINDOW_DAYS} days`,
				`up to ${FYP.pools.room} rooms`,
				`up to ${FYP.pools.scene} scenes`
			],
			'fy-responses': [
				`every ${FYP.engagementHalfLifeHours} hours`,
				`After ${SIGNAL_WINDOW_DAYS} days`,
				`at most ${FYP.maxPointsPerPerson} to an item`,
				`first ${FYP.newAccountHours} hours of an account count for ${percent(FYP.newAccountWeight)}`,
				`after ${FYP.ageCapHours} hours`,
				`within ${FYP.followWindowHours} hours`,
				`times shown ÷ ${FYP.exposureScale}`,
				`age in hours ÷ ${FYP.ageScaleHours}`,
				`pace + ${FYP.velocityMidpoint}`
			],
			'fy-connection': [`past ${FYP.interactionDays} days`],
			'fy-freshness': [`every ${FYP.freshnessHalfLifeHours} hours`],
			'fy-chance': [`every ${FYP.discoveryEvery} places`, `shown ÷ ${FYP.exposureScale}`],
			'fy-listening': [
				`at least ${percent(PLAY_OUTCOME.completeRatio)}`,
				`at least ${PLAY_OUTCOME.skipMinSeconds} second`,
				`before ${PLAY_OUTCOME.skipMaxSeconds} seconds`,
				`before ${percent(PLAY_OUTCOME.skipMaxRatio)}`,
				`skipped + ${FYP.listeningPrior}`,
				`past ${SIGNAL_WINDOW_DAYS} days`,
				`after ${SIGNAL_RETENTION_DAYS} days`,
				`stored with your account, and it counts a little as a response (${FYP.engagement.play})`
			],
			'fy-variety': [
				`at least ${FYP.authorGap} other items`,
				`at most ${FYP.authorMaxPerWindow} by one creator in any ${FYP.authorWindow}`,
				`has ${FOR_YOU_PAGE_SIZE} items`,
				`up to ${SNAPSHOT_HOURS} hours`
			],
			'fy-unowned': [`at most ${FYP.pools.unowned} posts and ${FYP.pools.unowned} tracks`],
			charts: [
				`play counts ${CHART_POINTS.plays}`,
				`comment ${CHART_POINTS.comments}`,
				`like ${CHART_POINTS.likes}`,
				`repost ${CHART_POINTS.reposts}`
			]
		};
		for (const [id, parts] of Object.entries(expected)) {
			for (const part of parts) expect(text(id)).toContain(part);
		}
	});

	it('has worked examples that add up and end as the text says', () => {
		const signal = tableRows('signal-example').map((row) => Number(row[1]));
		expect(signal.slice(0, -1).reduce((a, b) => a + b, 0)).toBe(signal.at(-1));
		expect(signalExample().points.ownReply + signalExample().points.ownAgent).toBe(0);
		const { post, track } = forYouExample();
		expect(post.total).toBeGreaterThan(track.total);
		expect(post.total - post.affinity).toBeLessThan(track.total);
		for (const { total, ...parts } of [post, track]) {
			expect(Object.values(parts).reduce((a, b) => a + b, 0)).toBeCloseTo(total);
		}
	});
});

describe('/how-it-works in three languages', () => {
	it.each(['nl', 'de'] as const)('%s has the same parts and numbers as English', (locale) => {
		const shape = (page: HowItWorksPage) =>
			sections(page).map((s) => [
				s.id,
				flat(s.blocks).map((b) =>
					typeof b === 'string'
						? 'p'
						: 'list' in b
							? b.list.length
							: (b as { table: { rows: string[][] } }).table.rows.length
				),
				strings(s)
					.join(' ')
					.match(NUMBER)
					?.map((x) => Number(x.replace(',', '.')))
					.sort((a, b) => a - b)
			]);
		expect(shape(HOW_IT_WORKS[locale])).toEqual(shape(HOW_IT_WORKS.en));
	});

	it.each(SUPPORTED_LOCALES)(
		'%s renders every text, with links to the public source',
		async (locale) => {
			const body = await html(locale);
			const plain = body
				.replace(/<!--.*?-->/g, '')
				.replace(/&amp;/g, '&')
				.replace(/&lt;/g, '<');
			for (const value of [
				...strings(sections(HOW_IT_WORKS[locale]).map(({ title, blocks }) => [title, blocks])),
				...HOW_IT_WORKS[locale].intro
			]) {
				expect(plain).toContain(value);
			}
			expect(body).toContain('href="https://github.com/epsilon-records/afterhour"');
			expect(body).toContain('/blob/main/src/lib/server/signal.ts');
			const ids = [...body.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
			expect(new Set(ids).size).toBe(ids.length);
		}
	);
});

describe('omitted limits', () => {
	it('are not on the page, in any language', () => {
		for (const locale of SUPPORTED_LOCALES) {
			const spam = strings(section('fy-spam', locale).blocks).join(' ');
			expect(spam).not.toMatch(/\d|%/);
			expect(spam).not.toMatch(
				/\b(two|three|four|five|six|seven|eight|nine|ten|half|twee|drie|vier|vijf|zes|zeven|acht|negen|tien|helft|zwei|drei|fünf|sechs|sieben|neun|zehn|hälfte)\b/i
			);
		}
		// The page sources never touch the constant that holds them.
		for (const name of readdirSync(TEXTS)) {
			expect(readFileSync(new URL(name, TEXTS), 'utf8')).not.toContain('FYP_GUARDS');
		}
	});

	it('are not in docs/FYP.md', () => {
		const doc = readFileSync('docs/FYP.md', 'utf8');
		const guards = doc.slice(doc.indexOf('### Guards'), doc.indexOf('### Diversity'));
		expect(guards.length).toBeGreaterThan(100);
		expect(guards).not.toMatch(/\d|\b(two|three|four|five|six|seven|eight|nine|ten|halved)\b/i);
	});
});

describe('docs/FYP.md matches the code', () => {
	const doc = readFileSync('docs/FYP.md', 'utf8').replace(/\s+/g, ' ');
	const has = (...parts: string[]) => {
		for (const part of parts) expect(doc).toContain(part);
	};

	it('formula', () => {
		const w = FYP.weights;
		for (const key of Object.keys(w) as (keyof typeof w)[]) has(`${w[key].toFixed(2)} * ${key}`);
		has(
			`impressions/${FYP.exposureScale}) * (1 + min(ageHours, ${FYP.ageCapHours})/${FYP.ageScaleHours}))`,
			`rate / (rate + ${FYP.velocityMidpoint})`,
			`sqrt(1 + impressions/${FYP.exposureScale})`,
			`/ ${FYP.freshnessHalfLifeHours}h)`,
			`completes + skips + ${FYP.listeningPrior})`
		);
	});

	it('tables', () => {
		const { post, track, room, scene, unowned } = FYP.pools;
		const e = FYP.engagement;
		const a = FYP.affinity;
		has(
			`| Posts | ${post.newest} | ${post.circle} | ${post.active} |`,
			`| Tracks | ${track.newest} | ${track.circle} | ${track.active} |`,
			`Up to ${room} live or upcoming rooms and up to ${scene} scenes`,
			`separate pool of ${unowned} each`,
			`| Echo | ${e.echo} |`,
			`| Track repost | ${e.track_repost} |`,
			`| Save | ${e.save} |`,
			`| Track like | ${e.track_like} |`,
			`| Reply | ${e.reply} |`,
			`| Track comment | ${e.track_comment} |`,
			`| Room join | ${e.room_join} |`,
			`within ${FYP.followWindowHours} hours after publishing | ${e.follow} |`,
			`| Scene join | ${e.scene_join} |`,
			`| Signed-in play | ${e.play} |`,
			`| Friend | ${a.friend} |`,
			`| Follow | ${a.follow} |`,
			`with the creator | ${a.interaction} each, max ${a.interactionMax} |`,
			`| Joined scene | ${a.scene} |`,
			`interacted with | ${a.tag} each, max ${a.tagMax} |`
		);
	});

	it('other numbers', () => {
		has(
			`from the last ${SIGNAL_WINDOW_DAYS} days`,
			`${FYP.engagementHalfLifeHours}-hour half-life`,
			`at most ${FYP.maxPointsPerPerson} points per item`,
			`first ${FYP.newAccountHours} hours of an account have ${FYP.newAccountWeight} weight`,
			`last ${FYP.interactionDays} days`,
			`at least ${PLAY_OUTCOME.completeRatio * 100}% heard`,
			`at least ${PLAY_OUTCOME.skipMinSeconds}s, under ${PLAY_OUTCOME.skipMaxSeconds}s and under ${PLAY_OUTCOME.skipMaxRatio * 100}% heard`,
			`at least ${FYP.authorGap} other items between`,
			`at most ${FYP.authorMaxPerWindow} by one creator in any ${FYP.authorWindow} in a row`,
			`A page has ${FOR_YOU_PAGE_SIZE} items`,
			`up to ${SNAPSHOT_HOURS} hours`,
			`${SIGNAL_WINDOW_DAYS}-day window`,
			`older than ${SIGNAL_RETENTION_DAYS} days`
		);
		expect(FYP.discoveryEvery).toBe(5); // "Every fifth slot"
		has('Every fifth slot');
	});
});
