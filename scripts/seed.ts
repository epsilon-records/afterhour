import { getDb } from '../src/lib/server/db.ts';
import { demoSeedEnabled, seedDemo } from '../src/lib/server/seed.ts';

if (!process.env.DATABASE_URL) {
	console.error('DATABASE_URL is required (Neon Postgres connection string).');
	process.exit(1);
}
if (!demoSeedEnabled()) {
	console.log(
		'Demo seeding is disabled in production. Set AFTERHOUR_SEED_DEMO=true to opt in explicitly.'
	);
	process.exit(0);
}
const db = await getDb();
const seeded = await seedDemo(db);
console.log(
	seeded
		? 'Seeded demo data into the Postgres database.'
		: 'Database already has users; nothing to seed.'
);
await db.close();
