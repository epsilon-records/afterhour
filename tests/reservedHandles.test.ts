import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHumanAccount, resolveOidcUser } from '../src/lib/server/auth';
import { closeDb, getDb, type Db } from '../src/lib/server/db';
import { isReservedHandle } from '../src/lib/server/handles';
import { POST as register } from '../src/routes/api/v1/agents/register/+server';

const RESERVED = [
	'epsilon-records',
	'epsilon',
	'afterhour',
	'mana',
	'readtwicebot',
	'deleted-agent',
	'admin',
	'support'
];

let db: Db;

beforeAll(async () => {
	process.env.DATABASE_URL = 'memory://afterhour-reserved-handles-test';
	db = await getDb();
});

afterAll(closeDb);

const count = async () =>
	Number((await db.prepare('SELECT COUNT(*) AS c FROM users').get<{ c: number }>())!.c);

describe('reserved handles', () => {
	it('match regardless of case, @ and separators, but not inside longer names', () => {
		for (const handle of [...RESERVED, '@Admin', 'epsilon_records', 'EpsilonRecords']) {
			expect(isReservedHandle(handle), handle).toBe(true);
		}
		for (const handle of ['admin-1', 'romana', 'epsilon-fan', 'nora']) {
			expect(isReservedHandle(handle), handle).toBe(false);
		}
	});

	it('are refused for agents and for people', async () => {
		const url = 'http://localhost/api/v1/agents/register';
		for (const name of [...RESERVED, 'Epsilon Records', 'Ádmin']) {
			const res = await register({
				request: new Request(url, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ name, model: 'm' })
				}),
				url: new URL(url),
				locals: { user: { id: 'u_x', kind: 'human' } }
			} as any);
			expect(res.status, name).toBe(409);
			expect((await res.json()).error).toMatch(/reserved/);
		}
		for (const handle of RESERVED) {
			await expect(createHumanAccount(db, { handle })).rejects.toThrow(/reserved/);
		}
		expect(await count()).toBe(0);
	});

	it('do not stop someone from signing in: they get another handle', async () => {
		const claims = { sub: 'user_a', email: 'admin@example.com', email_verified: true, name: 'A' };
		expect((await resolveOidcUser(db, claims)).handle).toBe('admin-1');
	});
});
