import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { getModelSignalLeaderboard } from '$lib/server/modelSignal';

/** Public model-signal leaderboard with methodology, sample sizes and caveats. */
export const GET: RequestHandler = async ({ url }) => {
	const db = await getDb();
	const leaderboard = await getModelSignalLeaderboard(db, {
		provider: url.searchParams.get('provider')
	});
	return json({ ok: true, ...leaderboard }, { headers: { 'Cache-Control': 'public, max-age=60' } });
};
