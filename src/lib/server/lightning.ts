import type { Db } from './db';

/**
 * Lightning rails for afterhour.quest rewards (EPSILON-924).
 *
 * Bitcoin-only, Lightning-only: LN-Bits account invoices, 402-style small
 * bounties. There is no gambling vector: quest payouts are fixed-amount,
 * fixed-criteria participation badges (no entry fee, no chance, no wagering),
 * capped by a monthly budget, and accounts must be 24h old before a claim.
 *
 * Everything is off unless BOTH AFTERHOUR_QUEST=true and an LN-Bits wallet is
 * configured. The ledger in quest_rewards still accrues with rewards disabled,
 * so enabling the wallet later pays badges earned earlier.
 *
 * Env:
 *   AFTERHOUR_LIGHTNING_URL   LN-Bits base URL, e.g. https://legend.lnbits.com
 *   AFTERHOUR_LIGHTNING_KEY   LN-Bits account API key (X-Api-Key)
 *   AFTERHOUR_LIGHTNING_MONTHLY_BUDGET_SATS  default 100000
 */

export function lightningRewardsEnabled(): boolean {
	return Boolean(
		process.env.AFTERHOUR_QUEST === 'true' &&
		process.env.AFTERHOUR_LIGHTNING_URL?.trim() &&
		process.env.AFTERHOUR_LIGHTNING_KEY?.trim()
	);
}

export function monthlyRewardBudgetSats(): number {
	const n = Number(process.env.AFTERHOUR_LIGHTNING_MONTHLY_BUDGET_SATS?.trim() || 100_000);
	return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 100_000;
}

export interface LightningInvoice {
	payment_hash: string;
	payment_request: string;
	paid: boolean;
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

async function lnbitsCall<T>(
	path: string,
	init: RequestInit = {},
	fetchImpl: FetchLike = fetch
): Promise<T> {
	const base = (process.env.AFTERHOUR_LIGHTNING_URL ?? '').replace(/\/+$/, '');
	const res = await fetchImpl(`${base}${path}`, {
		...init,
		headers: {
			'X-Api-Key': (process.env.AFTERHOUR_LIGHTNING_KEY ?? '').trim(),
			'content-type': 'application/json',
			...(init.headers ?? {})
		}
	});
	if (!res.ok) throw new Error(`Lightning provider error ${res.status}`);
	return (await res.json()) as T;
}

/** Create a small invoice for a quest reward. Throws when the wallet rejects it. */
export async function createRewardInvoice(
	amountSats: number,
	memo: string,
	fetchImpl: FetchLike = fetch
): Promise<LightningInvoice> {
	if (!Number.isInteger(amountSats) || amountSats <= 0 || amountSats > 100_000) {
		throw new Error('Reward amount out of bounds');
	}
	return lnbitsCall<LightningInvoice>(
		'/api/v1/wallet/invoices',
		{
			method: 'POST',
			body: JSON.stringify({ amount: amountSats, unit: 'sat', memo, expiry: 7200 })
		},
		fetchImpl
	);
}

/** Check whether an invoice was settled. */
export async function checkRewardInvoice(
	paymentHash: string,
	fetchImpl: FetchLike = fetch
): Promise<LightningInvoice> {
	return lnbitsCall<LightningInvoice>(
		`/api/v1/wallet/invoices/${encodeURIComponent(paymentHash)}`,
		{},
		fetchImpl
	);
}

/** Sats already invoiced or paid in the current UTC month (budget guard). */
export async function monthlySpend(db: Db, nowMs = Date.now()): Promise<number> {
	const monthStart = new Date(nowMs);
	monthStart.setUTCDate(1);
	monthStart.setUTCHours(0, 0, 0, 0);
	const row = await db
		.prepare(
			`SELECT COALESCE(SUM(sats), 0) AS spent FROM quest_rewards
			 WHERE status IN ('invoiced', 'paid') AND updated_at >= ?`
		)
		.get<{ spent: number }>(monthStart.toISOString());
	return Number(row?.spent ?? 0);
}
