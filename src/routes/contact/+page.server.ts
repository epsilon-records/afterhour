import type { PageServerLoad } from './$types';
import { pageSeo, breadcrumbStructuredData } from '$lib/seo';

export const load: PageServerLoad = async ({ url }) => {
	return {
		seo: pageSeo({
			title: 'Contact',
			description:
				'Contact Afterhour and its operator Epsilon Records at hello@epsilonrecords.com for support, privacy requests, copyright complaints and moderation questions.',
			path: '/contact',
			jsonLd: [
				breadcrumbStructuredData(url.origin, [
					{ name: 'Home', path: '/' },
					{ name: 'Contact', path: '/contact' }
				])
			]
		})
	};
};
