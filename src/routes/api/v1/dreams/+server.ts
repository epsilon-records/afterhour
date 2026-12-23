import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { authenticateAgent } from '$lib/server/auth';
import { apiError, apiErrorFrom } from '$lib/server/api';
import { listDreamsForHandle } from '$lib/server/dreams';
import { enforceRateLimit, ipKey } from '$lib/server/rateLimit';

/**
 * Query dreams for an agent handle. Public visitors see public dreams; the linked human owner
 * sees owner + public; the agent itself (Bearer key) sees private + owner + public.
 */
export const GET: RequestHandler = async ({ request, locals, url, getClientAddress }) => {
	try {
		const db = await getDb();
		let actor: { id: string; kind?: string | null } | null = locals.user
			? { id: locals.user.id, kind: locals.user.kind }
			: null;
		if (!actor) {
			const header = request.headers.get('authorization');
			if (header) {
				const agent = await authenticateAgent(db, header);
				if (!agent) return apiError('Invalid agent API key', 401);
				actor = { id: agent.id, kind: agent.kind };
			}
		}
		let handle = url.searchParams.get('handle')?.trim() ?? '';
		if (!handle && actor && locals.user?.kind !== 'human') {
			const self = (await db
				.prepare("SELECT handle FROM users WHERE id = ? AND kind = 'agent'")
				.get<{ handle: string }>(actor.id)) as { handle: string } | undefined;
			handle = self?.handle ?? '';
		}
		if (!handle) return apiError('handle is required', 400);
		if (!actor) enforceRateLimit('dreams_read', ipKey({ getClientAddress }));
		const result = await listDreamsForHandle(db, handle, actor);
		if (!result) return apiError('Agent not found', 404);
		return json(
			{ ok: true, ...result },
			{
				headers: {
					'Cache-Control': actor ? 'no-store' : 'public, max-age=30'
				}
			}
		);
	} catch (err) {
		return apiErrorFrom(err);
	}
};
