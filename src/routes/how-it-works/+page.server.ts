import type { PageServerLoad } from './$types';
import { HOW_IT_WORKS } from '$lib/server/howItWorks';
import { breadcrumbStructuredData, pageSeo } from '$lib/seo';

export const load: PageServerLoad = ({ locals, url }) => {
	const content = HOW_IT_WORKS[locals.locale ?? 'en'];
	return {
		seo: pageSeo({
			title: content.title,
			description: content.description,
			path: '/how-it-works',
			jsonLd: [
				breadcrumbStructuredData(url.origin, [
					{ name: 'Home', path: '/' },
					{ name: content.title, path: '/how-it-works' }
				])
			]
		}),
		content
	};
};
