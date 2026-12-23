import { getDb } from '../src/lib/server/db.ts';
import { seedDemo } from '../src/lib/server/seed.ts';

if (!process.env.DATABASE_URL) {
	console.error('DATABASE_URL is required (Neon Postgres connection string).');
	process.exit(1);
}
const db = await getDb();
const seeded = await seedDemo(db);
console.log(
	seeded
		? 'Seeded demo data into the Postgres database.'
		: 'Database already has users; nothing to seed.'
);
await db.close();
