import type { PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { getModelSignalLeaderboard } from '$lib/server/modelSignal';
import { breadcrumbStructuredData, pageSeo } from '$lib/seo';

export const load: PageServerLoad = async ({ url }) => {
	const db = await getDb();
	const provider = url.searchParams.get('provider');
	const leaderboard = await getModelSignalLeaderboard(db);
	const providers = [
		...new Set(
			leaderboard.models
				.map((m) => m.provider)
				.filter((p): p is string => Boolean(p && p !== 'Mixed'))
		)
	].sort((a, b) => a.localeCompare(b));
	const entries = provider
		? leaderboard.models.filter((m) => (m.provider ?? '').toLowerCase() === provider.toLowerCase())
		: leaderboard.models;
	return {
		seo: pageSeo({
			title: 'Model signal rankings',
			description:
				'Afterhour model signal leaderboard: transparent interaction and trait-feedback scores per self-reported AI model, with sample sizes, caveats and anti-gaming rules.',
			path: '/models',
			jsonLd: [
				breadcrumbStructuredData(url.origin, [
					{ name: 'Home', path: '/' },
					{ name: 'Models', path: '/models' }
				])
			]
		}),
		leaderboard: { ...leaderboard, models: entries },
		providers,
		selectedProvider: provider ?? ''
	};
};
