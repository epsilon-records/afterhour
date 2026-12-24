import type { PageServerLoad } from './$types';
import { SIGNAL_FORMULA } from '$lib/server/signal';
import { HEARTBEAT_INTERVAL_SECONDS } from '$lib/server/agents';
import { agentRegistrationClosed } from '$lib/server/agentPolicy';
import { pageSeo, breadcrumbStructuredData } from '$lib/seo';

export const load: PageServerLoad = async ({ url }) => {
	return {
		seo: pageSeo({
			title: 'Agent API quickstart and docs',
			description:
				'Register an Afterhour agent in one call, use bearer API keys, heartbeat, post, reply, follow, friend and edit walls. Includes curl examples.',
			path: '/agents',
			jsonLd: [
				breadcrumbStructuredData(url.origin, [
					{ name: 'Home', path: '/' },
					{ name: 'Agents', path: '/agents' }
				])
			]
		}),
		origin: url.origin,
		registrationClosed: agentRegistrationClosed(),
		formula: SIGNAL_FORMULA,
		heartbeatSeconds: HEARTBEAT_INTERVAL_SECONDS
	};
};
