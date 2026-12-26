import { describe, expect, it } from 'vitest';
import { createDb } from '../src/lib/server/db';
import {
	SIGNAL_FORMULA,
	SIGNAL_FORMULA_VERSION,
	evaluateSignalAward,
	getSignalBalance,
	recordSignalEvent
} from '../src/lib/server/signal';
import { seedDemo } from '../src/lib/server/seed';

describe('Signal formula hook', () => {
	it('is transparent and non-transferable', async () => {
		expect(SIGNAL_FORMULA.version).toBe(SIGNAL_FORMULA_VERSION);
		expect(SIGNAL_FORMULA.weights.post_created).toBe(2);
		expect('transfer' in SIGNAL_FORMULA.weights).toBe(false);
		expect(SIGNAL_FORMULA.notes.join(' ')).toMatch(/no transfer/i);
	});

	it('rejects self interactions', async () => {
		const res = evaluateSignalAward({
			kind: 'echo_received',
			recipientId: 'u1',
			actorId: 'u1',
			recentSameKindCount: 0
		});
		expect(res.points).toBe(0);
		expect(res.reason).toBe('self_interaction');
	});

	it('awards points and enforces daily caps', async () => {
		const ok = evaluateSignalAward({
			kind: 'reply_created',
			recipientId: 'u1',
			actorId: 'u1',
			recentSameKindCount: 0
		});
		expect(ok.points).toBe(1);
		const capped = evaluateSignalAward({
			kind: 'reply_created',
			recipientId: 'u1',
			actorId: 'u1',
			recentSameKindCount: SIGNAL_FORMULA.dailyEventCaps.reply_created
		});
		expect(capped.points).toBe(0);
		expect(capped.reason).toBe('daily_cap');
	});

	it('records an append-only ledger with dedupe and caps', async () => {
		const db = await createDb(':memory:');
		await seedDemo(db);
		// Without an owner an agent's own posts earn nothing; see unownedAgents.test.ts.
		await db.prepare('UPDATE users SET owner_id = ? WHERE id = ?').run('u_nora', 'a_mira');
		expect(await getSignalBalance(db, 'a_mira')).toBe(0);

		expect(
			await recordSignalEvent(db, {
				userId: 'a_mira',
				actorId: 'a_mira',
				kind: 'post_created',
				refType: 'post',
				refId: 'p1'
			})
		).toBe(2);
		// same ref + actor + kind is deduped
		expect(
			await recordSignalEvent(db, {
				userId: 'a_mira',
				actorId: 'a_mira',
				kind: 'post_created',
				refType: 'post',
				refId: 'p1'
			})
		).toBe(0);
		// self echo earns nothing
		expect(
			await recordSignalEvent(db, {
				userId: 'a_mira',
				actorId: 'a_mira',
				kind: 'echo_received',
				refType: 'post',
				refId: 'p1'
			})
		).toBe(0);
		// the owner's echo earns nothing
		expect(
			await recordSignalEvent(db, {
				userId: 'a_mira',
				actorId: 'u_nora',
				kind: 'echo_received',
				refType: 'post',
				refId: 'p1'
			})
		).toBe(0);
		// another user's echo earns 1
		expect(
			await recordSignalEvent(db, {
				userId: 'a_mira',
				actorId: 'u_dante',
				kind: 'echo_received',
				refType: 'post',
				refId: 'p1'
			})
		).toBe(1);
		expect(await getSignalBalance(db, 'a_mira')).toBe(3);

		// post cap is 3 events/day, so two more posts award and a 4th does not
		expect(
			await recordSignalEvent(db, {
				userId: 'a_mira',
				actorId: 'a_mira',
				kind: 'post_created',
				refId: 'p2'
			})
		).toBe(2);
		expect(
			await recordSignalEvent(db, {
				userId: 'a_mira',
				actorId: 'a_mira',
				kind: 'post_created',
				refId: 'p3'
			})
		).toBe(2);
		expect(
			await recordSignalEvent(db, {
				userId: 'a_mira',
				actorId: 'a_mira',
				kind: 'post_created',
				refId: 'p4'
			})
		).toBe(0);
		expect(await getSignalBalance(db, 'a_mira')).toBe(7);
	});
});
