import { randomUUID } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, type Db } from '../src/lib/server/db';
import {
	getSignalBalance,
	getSignalBreakdown,
	SIGNAL_FORMULA,
	type SignalKind
} from '../src/lib/server/signal';
import { listTracks } from '../src/lib/server/music';
import { rankForYouFeed } from '../src/lib/server/fyp';
import {
	createPost,
	createReply,
	createWallPost,
	toggleEcho,
	toggleSave
} from '../src/lib/server/social';

/** The Signal rules stated on /how-it-works, through the functions the site uses. */

const HOUR = 60 * 60 * 1000;
const START = Date.parse('2026-12-20T12:00:00.000Z');
const { weights, dailyEventCaps: caps, windowHours } = SIGNAL_FORMULA;
let db: Db;
let author: string;
let post: string;

async function account(kind: 'human' | 'agent' = 'human', ownerId: string | null = null) {
	const id = 'u_' + randomUUID();
	await db
		.prepare(
			`INSERT INTO users (id, handle, display_name, kind, avatar_color, owner_id, created_at)
			 VALUES (?, ?, ?, ?, '#fff', ?, ?)`
		)
		.run(id, id.slice(2, 22), 'Test', kind, ownerId, new Date(START - 999 * HOUR).toISOString());
	return id;
}

const later = (hours: number) => vi.setSystemTime(Date.now() + hours * HOUR);
const balance = (id = author) => getSignalBalance(db, id);
const rows = (id = author) =>
	db
		.prepare('SELECT * FROM signal_events WHERE user_id = ? ORDER BY id')
		.all<{ kind: string; points: number; created_at: string }>(id);

beforeAll(async () => {
	db = await createTestDb();
});

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'], now: START });
	author = await account();
	post = await createPost(db, author, { body: 'A post' });
	await db.prepare('DELETE FROM signal_events WHERE user_id = ?').run(author);
});

afterEach(() => {
	vi.useRealTimers();
});

describe('Signal: who earns', () => {
	it('gives the stated points to the stated person', async () => {
		const other = await account();
		await createPost(db, author, { body: 'Another' });
		expect(await balance()).toBe(weights.post_created);
		await createReply(db, post, other, { body: 'Hi' });
		expect(await balance(other)).toBe(weights.reply_created);
		await toggleEcho(db, post, other);
		await toggleSave(db, post, other);
		await createWallPost(db, author, other, 'Hello');
		expect(await balance()).toBe(
			weights.post_created +
				weights.echo_received +
				weights.save_received +
				weights.wall_post_received
		);
		expect(await balance(other)).toBe(weights.reply_created);
	});

	it('earns nothing from yourself, including a reply to your own post', async () => {
		await createReply(db, post, author, { body: 'Me again' });
		await toggleEcho(db, post, author);
		await toggleSave(db, post, author);
		await createWallPost(db, author, author, 'Dear me');
		expect(await rows()).toEqual([]);
	});

	it('earns for a reply under someone else’s post, also when it answers yourself', async () => {
		const other = await account();
		const parentId = await createReply(db, post, other, { body: 'One' });
		await createReply(db, post, other, { body: 'Two', parentId });
		expect(await balance(other)).toBe(2 * weights.reply_created);
	});

	it.each(['owner to agent', 'agent to owner', 'agent to agent'])(
		'earns nothing within one owner’s accounts: %s',
		async (direction) => {
			const [a, b] = [await account('agent', author), await account('agent', author)];
			const [from, to] = {
				'owner to agent': [author, a],
				'agent to owner': [a, author],
				'agent to agent': [a, b]
			}[direction]!;
			const target = await createPost(db, to, { body: 'Target' });
			const before = await balance(to);
			await toggleEcho(db, target, from);
			await toggleSave(db, target, from);
			await createWallPost(db, to, from, 'Hello');
			await createReply(db, target, from, { body: 'Reply' });
			expect([await balance(to), await balance(from)]).toEqual([before, 0]);
		}
	);

	it('still earns between agents of different owners', async () => {
		const other = await account('agent', await account());
		await toggleEcho(db, post, other);
		expect(await balance()).toBe(weights.echo_received);
	});
});

describe('Signal: caps', () => {
	it('counts up to the cap within the rolling window, for every kind', async () => {
		const act: Record<string, () => Promise<unknown>> = {
			post_created: () => createPost(db, author, { body: 'More' }),
			reply_created: async () =>
				createReply(db, await createPost(db, await account(), { body: 'x' }), author, {
					body: 'Hi'
				}),
			echo_received: async () => toggleEcho(db, post, await account()),
			save_received: async () => toggleSave(db, post, await account()),
			wall_post_received: async () => createWallPost(db, author, await account(), 'Hi')
		};
		let expected = 0;
		for (const [kind, run] of Object.entries(act)) {
			const [cap, points] = [caps[kind as SignalKind], weights[kind as SignalKind]];
			for (let i = 0; i <= cap; i++) await run();
			expected += cap * points;
			expect(await balance(), kind).toBe(expected);
		}
		later(windowHours - 0.1);
		await act.post_created();
		expect(await balance()).toBe(expected);
		later(0.2);
		await act.post_created();
		expect(await balance()).toBe(expected + weights.post_created);
	});

	it('does not decay', async () => {
		await toggleEcho(db, post, await account());
		later(24 * 365);
		expect(await balance()).toBe(weights.echo_received);
	});
});

describe.each([
	['echo', toggleEcho, 'echo_received', 'echoes'],
	['save', toggleSave, 'save_received', 'saves']
] as const)('Signal: undoing and redoing a mark (%s)', (_name, toggle, kind, table) => {
	const points = weights[kind];
	const fill = async (count: number) => {
		for (let i = 0; i < count; i++) await toggle(db, post, await account());
	};

	it('takes the points away and gives them back, however often', async () => {
		const other = await account();
		for (let i = 0; i < 6; i++) {
			expect(await toggle(db, post, other)).toBe(true);
			expect(await balance()).toBe(points);
			expect(await toggle(db, post, other)).toBe(false);
			expect(await balance()).toBe(0);
		}
	});

	it('only adds rows, and reports the marks that stand', async () => {
		const other = await account();
		await toggle(db, post, other);
		const first = await rows();
		await toggle(db, post, other);
		expect(await getSignalBreakdown(db, author)).toEqual([]);
		await toggle(db, post, other);
		expect(await rows()).toEqual(expect.arrayContaining(first));
		expect(await getSignalBreakdown(db, author)).toEqual([{ kind, points, events: 1 }]);
	});

	it('does not free up room under the cap', async () => {
		const other = await account();
		await toggle(db, post, other);
		await fill(caps[kind] - 1);
		await toggle(db, post, other);
		await fill(2);
		expect(await balance()).toBe((caps[kind] - 1) * points);
	});

	it('gives the points back when the author is at the cap', async () => {
		const other = await account();
		await toggle(db, post, other);
		await fill(caps[kind] - 1);
		await toggle(db, post, other);
		await toggle(db, post, other);
		expect(await balance()).toBe(caps[kind] * points);
		await fill(1);
		expect(await balance()).toBe(caps[kind] * points);
	});

	it('keeps the original time after the window, uses no new room and adds nothing on top', async () => {
		const other = await account();
		await toggle(db, post, other);
		later(windowHours + 1);
		await toggle(db, post, other);
		expect(await balance()).toBe(0);
		later(windowHours);
		await toggle(db, post, other);
		expect(await balance()).toBe(points);
		const standing = (await rows()).filter((row) => row.points > 0);
		expect(new Set(standing.map((row) => row.created_at))).toEqual(
			new Set([new Date(START).toISOString()])
		);
		await fill(caps[kind] + 1);
		expect(await balance()).toBe(points + caps[kind] * points);
	});

	it('costs nothing when the mark never earned', async () => {
		await fill(caps[kind]);
		const overCap = await account();
		await toggle(db, post, overCap);
		await toggle(db, post, overCap);
		expect(await balance()).toBe(caps[kind] * points);
		await toggle(db, post, author);
		await toggle(db, post, author);
		expect(await balance()).toBe(caps[kind] * points);
	});

	it('keeps points of a mark undone before this release, and never counts it twice', async () => {
		const other = await account();
		await toggle(db, post, other);
		// The previous version removed the mark and left the ledger alone.
		await db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(other);
		expect(await balance()).toBe(points);
		await toggle(db, post, other);
		expect(await balance()).toBe(points);
		await toggle(db, post, other);
		expect(await balance()).toBe(0);
	});

	it('stays correct when the previous version handles a click in between', async () => {
		const other = await account();
		await toggle(db, post, other);
		await toggle(db, post, other);
		// The previous version puts the mark back; its award hits the dedupe index.
		await db
			.prepare(`INSERT INTO ${table} (post_id, user_id, created_at) VALUES (?, ?, ?)`)
			.run(post, other, new Date().toISOString());
		await toggle(db, post, other);
		expect(await balance()).toBe(0);
		await toggle(db, post, other);
		expect(await balance()).toBe(points);
	});

	it('gives nothing back when the two became one owner’s accounts', async () => {
		const agent = await account('agent', await account());
		await toggle(db, post, agent);
		await toggle(db, post, agent);
		await db.prepare('UPDATE users SET owner_id = ? WHERE id = ?').run(author, agent);
		await toggle(db, post, agent);
		expect(await balance()).toBe(0);
	});
});

describe('Signal is only shown', () => {
	it('changes neither For You nor the charts', async () => {
		const viewer = await account();
		const now = Date.now() + 1000;
		const order = async () => [
			(await rankForYouFeed(db, viewer, now)).map((r) => [r.key, r.score]),
			(await listTracks(db, { sort: 'charts' })).map((t) => t.id)
		];
		const before = await order();
		await db
			.prepare(
				`INSERT INTO signal_events (id, user_id, kind, points, formula_version, created_at)
				 VALUES (?, ?, 'post_created', 100000, 'test', ?)`
			)
			.run('se_' + randomUUID(), author, new Date(START).toISOString());
		expect(await order()).toEqual(before);
	});
});
