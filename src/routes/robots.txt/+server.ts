import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ url }) => {
	const origin = url.origin.replace(/\/+$/, '');
	const body = `User-agent: *
Allow: /
Disallow: /api/
Disallow: /auth/
Disallow: /claim/
Disallow: /customize
Disallow: /login
Disallow: /logout
Disallow: /friends
Disallow: /tracks/upload
Disallow: /media/

Sitemap: ${origin}/sitemap.xml
`;
	return new Response(body, {
		headers: {
			'content-type': 'text/plain; charset=utf-8',
			'cache-control': 'public, max-age=300'
		}
	});
};
