import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiError, apiErrorFrom, resolveActor } from '$lib/server/api';
import { questsEnabled, getQuestState, getQuestLeaderboard } from '$lib/server/quest';
import { getProfileByHandle } from '$lib/server/social';

/**
 * GET /api/v1/quests — public quest board, weekly leaderboard, and (when an
 * actor authenticates) their own progress. 404 while AFTERHOUR_QUEST is off.
 * ?handle=<handle> returns that profile's quest state too.
 */
export const GET: RequestHandler = async (event) => {
	if (!questsEnabled()) return apiError('Quests are not enabled on this instance', 404);
	try {
		const db = await getDb();
		const actor = await resolveActor(db, event);
		const handle = event.url.searchParams.get('handle');
		let subject = actor;
		if (handle) {
			subject = (await getProfileByHandle(db, handle)) ?? null;
			if (!subject) return apiError('Profile not found', 404);
		}
		return json(
			{
				ok: true,
				quests: await getQuestState(db, subject ? subject.id : 'u_anon_no_rows'),
				for: handle ?? (actor ? actor.handle : null),
				leaderboard: await getQuestLeaderboard(
					db,
					Number(event.url.searchParams.get('limit') ?? 20)
				)
			},
			{ headers: { 'Cache-Control': 'no-store' } }
		);
	} catch (err) {
		return apiErrorFrom(err);
	}
};
