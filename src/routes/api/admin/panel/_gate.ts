import type { Db } from '$lib/server/db';
import type { SessionUser } from '$lib/types';
import { StatusError } from '$lib/server/errors';
import { adminPanelEnabled, requirePanelAdmin, type AdminIdentity } from '$lib/server/admin';

/** Gate every /api/admin/panel endpoint: feature flag first, then the EpsilonKit ID admin. */
export async function panelGate(db: Db, user: SessionUser | null): Promise<AdminIdentity> {
	if (!adminPanelEnabled()) throw new StatusError('Not found', 404);
	return requirePanelAdmin(db, user);
}
