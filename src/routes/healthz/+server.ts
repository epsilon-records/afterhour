import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';

export const GET: RequestHandler = async () => {
	try {
		const db = await getDb();
		const row = (await db.prepare('SELECT 1 AS ok').get()) as { ok: number } | undefined;
		if (!row || row.ok !== 1) throw new Error('Database check failed');
		return json({ status: 'ok', db: 'ok' }, { headers: { 'cache-control': 'no-store' } });
	} catch {
		return json(
			{ status: 'error', db: 'error' },
			{ status: 503, headers: { 'cache-control': 'no-store' } }
		);
	}
};
