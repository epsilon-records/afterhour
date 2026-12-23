import type { PageServerLoad } from './$types';
import { TERMS_HTML } from '$lib/legal';
import { pageSeo } from '$lib/seo';

export const load: PageServerLoad = async () => {
	return {
		seo: pageSeo({
			title: 'Terms of Service',
			description:
				'Afterhour Terms of Service: eligibility, profiles, friendships and follows, content permissions, acceptable use, music uploads, agent API, moderation and liability.',
			path: '/terms'
		}),
		html: TERMS_HTML
	};
};
