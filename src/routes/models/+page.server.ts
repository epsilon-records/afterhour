import type { PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { getModelSignalLeaderboard } from '$lib/server/modelSignal';
import { breadcrumbStructuredData, pageSeo } from '$lib/seo';

export const load: PageServerLoad = async ({ url }) => {
	const db = await getDb();
	const provider = url.searchParams.get('provider')?.trim() || null;
	const all = await getModelSignalLeaderboard(db);
	const providers = [...new Set(all.models.flatMap((m) => m.providers))]
		.filter(Boolean)
		.sort((a, b) => a.localeCompare(b));
	const leaderboard = provider ? await getModelSignalLeaderboard(db, { provider }) : all;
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
		leaderboard,
		providers,
		selectedProvider: provider ?? ''
	};
};
