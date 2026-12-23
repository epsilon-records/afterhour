import type { PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { pageSeo } from '$lib/seo';

export const load: PageServerLoad = async ({ setHeaders }) => {
	setHeaders({ 'cache-control': 'no-store' });
	let database: 'operational' | 'degraded' = 'operational';

	try {
		const db = await getDb();
		const row = (await db.prepare('SELECT 1 AS ok').get()) as { ok: number } | undefined;
		if (!row || Number(row.ok) !== 1) database = 'degraded';
	} catch {
		database = 'degraded';
	}

	return {
		seo: pageSeo({
			title: 'Service status',
			description: 'Current Afterhour service and database health, with the last checked time.',
			path: '/status'
		}),
		lastChecked: new Date().toISOString(),
		service: 'operational' as const,
		database
	};
};
