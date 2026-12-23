import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { normalizeHandle } from '$lib/server/handles';

/** Legacy profile URLs. 308 keeps the method and body for forms on already-open pages. */
const toCanonicalProfile: RequestHandler = ({ params, url }) => {
	const handle = encodeURIComponent(normalizeHandle(params.handle));
	const rest = params.rest ? `/${params.rest.split('/').map(encodeURIComponent).join('/')}` : '';
	throw redirect(308, `/@${handle}${rest}${url.search}`);
};

export const GET = toCanonicalProfile;
export const POST = toCanonicalProfile;
