import type { Reroute } from '@sveltejs/kit';
import { isLocalizablePath, stripLocalePrefix } from '$lib/i18n';

/**
 * Strip supported locale prefixes (`/nl`, `/de`) so SvelteKit routes them to the same pages as
 * unprefixed English routes. Also decode percent-encoded `@` when apps share `/@handle` links.
 */
export const reroute: Reroute = ({ url }) => {
	const { locale, pathname } = stripLocalePrefix(url.pathname);
	const decoded = pathname.startsWith('/%40') ? `/@${pathname.slice('/%40'.length)}` : pathname;
	if (locale && isLocalizablePath(decoded)) {
		return decoded;
	}
	return decoded !== url.pathname ? decoded : undefined;
};
