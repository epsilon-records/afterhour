import { createDb, getDb } from '../src/lib/server/db.ts';
import { seedDemo } from '../src/lib/server/seed.ts';
import path from 'node:path';

const explicit = process.argv[2];
if (explicit) {
	const db = createDb(path.resolve(explicit));
	const seeded = seedDemo(db);
	console.log(
		seeded ? `Seeded demo data into ${explicit}` : 'Database already has users; nothing to seed.'
	);
	db.close();
} else {
	const db = getDb();
	const seeded = seedDemo(db);
	console.log(
		seeded
			? 'Seeded demo data into local database.'
			: 'Database already has users; nothing to seed.'
	);
	db.close();
}
