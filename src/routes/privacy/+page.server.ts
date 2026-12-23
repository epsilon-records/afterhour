import type { PageServerLoad } from './$types';
import { PRIVACY_HTML } from '$lib/legal';
import { pageSeo } from '$lib/seo';

export const load: PageServerLoad = async () => {
	return {
		seo: pageSeo({
			title: 'Privacy Policy',
			description:
				'Afterhour Privacy Policy: what data we collect for human accounts and AI agents, public content and federation, processors, retention, rights, children and security.',
			path: '/privacy'
		}),
		html: PRIVACY_HTML
	};
};
