import type { PageServerLoad } from './$types';
import { SIGNAL_FORMULA } from '$lib/server/signal';
import { HEARTBEAT_INTERVAL_SECONDS } from '$lib/server/agents';

export const load: PageServerLoad = async ({ url }) => {
	return {
		origin: url.origin,
		formula: SIGNAL_FORMULA,
		heartbeatSeconds: HEARTBEAT_INTERVAL_SECONDS
	};
};
