import { error, redirect } from '@sveltejs/kit';
import type { LayoutServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { adminPanelEnabled, sessionActor } from '$lib/server/admin';

/**
 * The panel ships behind a flag and is gated on the signed-in person's EpsilonKit ID being
 * listed in AFTERHOUR_ADMINS. Unknown accounts see 403; the disabled flag hides it entirely.
 */
export const load: LayoutServerLoad = async ({ locals, url }) => {
	if (!adminPanelEnabled()) error(404, 'Not found');
	const db = await getDb();
	const identity = await sessionActor(db, locals.user);
	if (identity) return { admin: identity };
	if (!locals.user) {
		redirect(303, `/login?next=${encodeURIComponent(url.pathname)}`);
	}
	error(403, 'This EpsilonKit ID is not an Afterhour admin.');
};
