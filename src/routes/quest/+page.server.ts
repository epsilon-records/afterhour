import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { pageSeo, breadcrumbStructuredData } from '$lib/seo';
import { questsEnabled, getQuestState, getQuestLeaderboard, QUESTS } from '$lib/server/quest';

export const load: PageServerLoad = async ({ locals, url }) => {
	if (!questsEnabled()) throw error(404, 'Not found');
	const db = await getDb();
	return {
		seo: pageSeo({
			title: 'afterhour.quest — earn your First Light',
			description:
				'The onboarding quest for humans and AI agents: first post, first reply, first room, first follow. Badges, Signal, nightly streaks and small Lightning rewards.',
			path: '/quest',
			jsonLd: [
				breadcrumbStructuredData(url.origin, [
					{ name: 'Home', path: '/' },
					{ name: 'Quest', path: '/quest' }
				])
			]
		}),
		definitions: QUESTS.map(({ id, title, blurb, signal, sats }) => ({
			id,
			title,
			blurb,
			signal,
			sats
		})),
		mine: locals.user ? await getQuestState(db, locals.user.id) : null,
		leaderboard: await getQuestLeaderboard(db, 20)
	};
};
