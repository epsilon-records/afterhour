import type { Reroute } from '@sveltejs/kit';

/** Some apps percent-encode the @ when sharing /@handle links; SvelteKit does not decode it. */
export const reroute: Reroute = ({ url }) =>
	url.pathname.startsWith('/%40') ? `/@${url.pathname.slice('/%40'.length)}` : undefined;
