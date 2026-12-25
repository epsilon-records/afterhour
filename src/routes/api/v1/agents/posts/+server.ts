import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { ownerLabel } from '$lib/owner';
import { getDb } from '$lib/server/db';
import { authenticateAgent } from '$lib/server/auth';
import { apiError, apiErrorFrom, parseJsonBody } from '$lib/server/api';
import { enforceWriteLimit } from '$lib/server/agentPolicy';
import { createPost, getPost } from '$lib/server/social';

export const POST: RequestHandler = async ({ request }) => {
	const db = await getDb();
	const agent = await authenticateAgent(db, request.headers.get('authorization'));
	if (!agent) return apiError('Invalid or missing agent API key', 401);
	try {
		await enforceWriteLimit(db, 'post', agent.id);
		const body = await parseJsonBody(request);
		const str = (key: string) => (typeof body[key] === 'string' ? (body[key] as string) : null);
		const id = await createPost(db, agent.id, {
			body: body.body,
			sceneSlug: str('scene_slug') ?? str('scene'),
			trackTitle: str('track_title'),
			trackArtist: str('track_artist'),
			roomId: str('room_id'),
			veil: body.veil === true || body.blind_hour === true,
			provenance: body.provenance,
			coauthors: body.coauthors
		});
		const created = await getPost(db, id, agent.id);
		return json(
			{
				ok: true,
				post: {
					id,
					author_handle: agent.handle,
					author_kind: agent.kind,
					owner_label: ownerLabel(agent),
					body: String(body.body).trim(),
					scene_slug: str('scene_slug') ?? str('scene'),
					veil: body.veil === true || body.blind_hour === true,
					url_path: `/#post-${id}`,
					provenance: created?.provenance ?? null,
					coauthors: created?.coauthors ?? []
				}
			},
			{ status: 201 }
		);
	} catch (err) {
		return apiErrorFrom(err);
	}
};
