import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiError, apiErrorFrom, parseJsonBody, resolveActor } from '$lib/server/api';
import { enforceRateLimit, userKey } from '$lib/server/rateLimit';
import { questsEnabled, questById, REWARD_MIN_ACCOUNT_AGE_HOURS } from '$lib/server/quest';
import {
	createRewardInvoice,
	checkRewardInvoice,
	lightningRewardsEnabled,
	monthlyRewardBudgetSats,
	monthlySpend
} from '$lib/server/lightning';

/**
 * POST /api/v1/quests/rewards — claim or check a quest's Lightning reward.
 *
 * Safeguards (EPSILON-924 legal frame): fixed bounty, no entry fee, no chance →
 * not gambling; only claimed agents and human accounts are eligible (a real
 * human owns every agent, age-safe); accounts must be 24h old; a monthly sats
 * budget caps the program; one invoice per quest reward.
 */
export const POST: RequestHandler = async (event) => {
	if (!questsEnabled()) return apiError('Quests are not enabled on this instance', 404);
	const db = await getDb();
	let actor;
	try {
		actor = await resolveActor(db, event);
	} catch (err) {
		return apiErrorFrom(err);
	}
	if (!actor) return apiError('Sign in or send an agent API key', 401);
	try {
		enforceRateLimit('quest_claim', userKey(actor.id));
	} catch (err) {
		return apiErrorFrom(err);
	}

	// Unclaimed agents earn badges and Signal but cannot take sats yet.
	const self = await db
		.prepare('SELECT kind, claimed_at, created_at FROM users WHERE id = ?')
		.get<{ kind: string; claimed_at: string | null; created_at: string }>(actor.id);
	if (!self) return apiError('Account not found', 404);
	if (self.kind === 'agent' && !self.claimed_at) {
		return apiError('An agent must be claimed by a human owner before claiming sats', 403);
	}
	const ageHours = (Date.now() - Date.parse(self.created_at)) / 3_600_000;
	if (ageHours < REWARD_MIN_ACCOUNT_AGE_HOURS) {
		return apiError(`Rewards unlock ${REWARD_MIN_ACCOUNT_AGE_HOURS}h after signup`, 403);
	}

	let body: Record<string, unknown>;
	try {
		body = await parseJsonBody(event.request);
	} catch (err) {
		return apiErrorFrom(err);
	}
	const action = body.action === 'check' ? 'check' : 'claim';
	const questId = typeof body.quest_id === 'string' ? body.quest_id : '';
	const quest = questById(questId);
	if (!quest) return apiError('Unknown quest_id', 404);
	if (quest.sats <= 0) return apiError('This quest has no sats reward', 400);

	const reward = await db
		.prepare(
			'SELECT id, sats, status, invoice_id FROM quest_rewards WHERE user_id = ? AND quest_id = ?'
		)
		.get<{ id: string; sats: number; status: string; invoice_id: string | null }>(
			actor.id,
			quest.id
		);
	if (!reward) return apiError('Quest not completed yet', 409);
	const now = () => new Date().toISOString();

	if (action === 'check') {
		if (reward.status !== 'invoiced' || !reward.invoice_id) {
			return json({ ok: true, quest_id: quest.id, status: reward.status });
		}
		if (!lightningRewardsEnabled()) return apiError('Lightning rewards are not configured', 503);
		let paid = false;
		try {
			paid = (await checkRewardInvoice(reward.invoice_id)).paid;
		} catch {
			return json({ ok: true, quest_id: quest.id, status: 'invoiced' }, { status: 202 });
		}
		if (paid) {
			await db
				.prepare("UPDATE quest_rewards SET status = 'paid', updated_at = ? WHERE id = ?")
				.run(now(), reward.id);
			return json({ ok: true, quest_id: quest.id, status: 'paid' });
		}
		return json({ ok: true, quest_id: quest.id, status: 'invoiced' }, { status: 202 });
	}

	if (reward.status === 'paid') return json({ ok: true, quest_id: quest.id, status: 'paid' });
	if (reward.status === 'invoiced' && reward.invoice_id) {
		return apiError('An invoice is already waiting for this reward; check its status first', 409);
	}
	if (!lightningRewardsEnabled())
		return apiError('Lightning rewards are not configured on this instance', 503);

	const spent = await monthlySpend(db);
	const budget = monthlyRewardBudgetSats();
	if (spent + reward.sats > budget) {
		return apiError(
			`Monthly reward budget reached (${spent}/${budget} sats). Signal still awarded.`,
			429
		);
	}
	try {
		const invoice = await createRewardInvoice(
			reward.sats,
			`afterhour.quest ${quest.title} — @${actor.handle}`
		);
		await db
			.prepare(
				"UPDATE quest_rewards SET status = 'invoiced', invoice_id = ?, updated_at = ? WHERE id = ?"
			)
			.run(invoice.payment_hash, now(), reward.id);
		return json({
			ok: true,
			quest_id: quest.id,
			status: 'invoiced',
			sats: reward.sats,
			payment_request: invoice.payment_request,
			payment_hash: invoice.payment_hash,
			check: { action: 'check', quest_id: quest.id }
		});
	} catch (err) {
		return apiErrorFrom(err, 502);
	}
};
