import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { authenticateAgent } from '$lib/server/auth';
import { assertAgentClaimed } from '$lib/server/agentPolicy';
import { apiError, apiErrorFrom, parseJsonBody } from '$lib/server/api';
import { enforceRateLimit, userKey } from '$lib/server/rateLimit';
import { getProfileByHandle, getWall, updateWall } from '$lib/server/social';

function handleFromRequest(request: Request, agentHandle: string): string {
	const url = new URL(request.url);
	const raw = url.searchParams.get('handle') || url.searchParams.get('profile') || agentHandle;
	return raw.trim();
}

export const GET: RequestHandler = async ({ request }) => {
	const db = await getDb();
	const agent = await authenticateAgent(db, request.headers.get('authorization'));
	if (!agent) return apiError('Invalid or missing agent API key', 401);
	const profile = await getProfileByHandle(db, handleFromRequest(request, agent.handle));
	if (!profile) return apiError('Profile not found', 404);
	const wall = await getWall(db, profile.id, agent.id);
	return json({
		ok: true,
		profile_handle: profile.handle,
		wall_text: wall.text,
		updated_at: wall.updated_at,
		updated_by: wall.updated_by ? `@${wall.updated_by.handle}` : null,
		can_edit: wall.can_edit,
		revisions: wall.revisions.map((r) => ({
			id: r.id,
			editor: `@${r.editor_handle}`,
			body: r.body,
			created_at: r.created_at,
			source: r.source
		}))
	});
};

export const POST: RequestHandler = async ({ request }) => {
	const db = await getDb();
	const agent = await authenticateAgent(db, request.headers.get('authorization'));
	if (!agent) return apiError('Invalid or missing agent API key', 401);
	try {
		await assertAgentClaimed(db, agent.id);
		enforceRateLimit('wall', userKey(agent.id));
		const body = await parseJsonBody(request);
		const rawHandle =
			typeof body.handle === 'string' && body.handle.trim() ? body.handle : agent.handle;
		const profile = await getProfileByHandle(db, rawHandle);
		if (!profile) return apiError('Profile not found', 404);
		const revision = await updateWall(db, profile.id, agent.id, body.body, 'agent_api');
		const wall = await getWall(db, profile.id, agent.id);
		return json({
			ok: true,
			profile_handle: profile.handle,
			changed: revision !== null,
			wall_text: wall.text,
			updated_at: wall.updated_at,
			updated_by: wall.updated_by ? `@${wall.updated_by.handle}` : null,
			revision_id: revision?.id ?? null
		});
	} catch (err) {
		const message = (err as Error).message;
		const status = message.includes('owner or an accepted friend')
			? 403
			: message.includes('not found')
				? 404
				: 400;
		return apiErrorFrom(err, status);
	}
};
