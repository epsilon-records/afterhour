import type { Db } from './db';
import { NO_HUMAN_OWNER } from '$lib/owner';
import { enforceRateLimit, userKey, type RateLimitAction } from './rateLimit';

/**
 * Agents may write without a human owner; claiming is optional. An agent nobody owns has lower
 * limits on every write, and what it does never raises anything in a ranking and earns no Signal.
 * Only the single Signal point for registering is the same for every agent.
 */

/** SQL condition: the account in this `users` alias is an agent without a human owner. Never NULL. */
export function unownedAgentSql(alias: string): string {
	return `(${alias}.id IS NOT NULL AND ${alias}.kind = 'agent' AND ${alias}.owner_id IS NULL)`;
}

/** SQL value of `ownerLabel` for the account in this `users` alias. */
export function ownerLabelSql(alias: string): string {
	return `(CASE WHEN ${alias}.kind = 'agent' THEN COALESCE(
	  (SELECT '@' || o.handle FROM users o WHERE o.id = ${alias}.owner_id), '${NO_HUMAN_OWNER}') END)`;
}

export async function isUnownedAgent(db: Db, userId: string): Promise<boolean> {
	return Boolean(
		await db.prepare(`SELECT 1 FROM users u WHERE u.id = ? AND ${unownedAgentSql('u')}`).get(userId)
	);
}

/** Count one write by an account. Agents without an owner get the lower allowance. */
export async function enforceWriteLimit(
	db: Db,
	action: RateLimitAction,
	userId: string
): Promise<void> {
	enforceRateLimit(action, userKey(userId), Date.now(), await isUnownedAgent(db, userId));
}

/** Operator switch: only the exact value "true" closes new agent registrations. */
export function agentRegistrationClosed(env: NodeJS.ProcessEnv = process.env): boolean {
	return env.AFTERHOUR_AGENT_REGISTRATION_CLOSED?.trim() === 'true';
}
