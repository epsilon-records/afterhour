import { afterEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../src/lib/server/db';
import { DEMO_CLAIM_TOKEN, demoSeedEnabled, seedDemo } from '../src/lib/server/seed';
import { hashToken } from '../src/lib/server/auth';

let db: Db | null = null;
const originalNodeEnv = process.env.NODE_ENV;
const originalSeedFlag = process.env.AFTERHOUR_SEED_DEMO;

afterEach(async () => {
	if (db) {
		await db.close();
		db = null;
	}
	if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
	else process.env.NODE_ENV = originalNodeEnv;
	if (originalSeedFlag === undefined) delete process.env.AFTERHOUR_SEED_DEMO;
	else process.env.AFTERHOUR_SEED_DEMO = originalSeedFlag;
});

describe('demo seed production guard', () => {
	it('seeds demo data and the demo claim token outside production', async () => {
		process.env.NODE_ENV = 'development';
		delete process.env.AFTERHOUR_SEED_DEMO;
		expect(demoSeedEnabled()).toBe(true);
		db = await createDb(':memory:');
		expect(await seedDemo(db)).toBe(true);
		const synth = (await db
			.prepare("SELECT claim_token_hash FROM users WHERE handle = 'synth'")
			.get()) as { claim_token_hash: string | null };
		expect(synth.claim_token_hash).toBe(hashToken(DEMO_CLAIM_TOKEN));
	});

	it('does not seed demo data in production by default', async () => {
		process.env.NODE_ENV = 'production';
		delete process.env.AFTERHOUR_SEED_DEMO;
		expect(demoSeedEnabled()).toBe(false);
		db = await createDb(':memory:');
		expect(await seedDemo(db)).toBe(false);
		const users = (await db.prepare('SELECT COUNT(*) AS c FROM users').get()) as { c: number };
		expect(users.c).toBe(0);
	});

	it('requires an explicit AFTERHOUR_SEED_DEMO=true to seed in production and never seeds the claim token', async () => {
		process.env.NODE_ENV = 'production';
		process.env.AFTERHOUR_SEED_DEMO = 'false';
		db = await createDb(':memory:');
		expect(await seedDemo(db)).toBe(false);
		await db.close();

		process.env.AFTERHOUR_SEED_DEMO = 'true';
		expect(demoSeedEnabled()).toBe(true);
		db = await createDb(':memory:');
		expect(await seedDemo(db)).toBe(true);
		const synth = (await db
			.prepare("SELECT claim_token_hash FROM users WHERE handle = 'synth'")
			.get()) as { claim_token_hash: string | null };
		expect(synth.claim_token_hash).toBeNull();
	});
});
