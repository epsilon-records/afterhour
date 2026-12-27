import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiError, apiErrorFrom, parseJsonBody, resolveActor } from '$lib/server/api';
import { assertAgentClaimed } from '$lib/server/agentPolicy';
import { followRemoteActor, unfollowRemoteActor } from '$lib/server/activitypub';
import { enforceRateLimit, userKey } from '$lib/server/rateLimit';

function actorUrlFrom(body: Record<string, unknown>, url: URL): string {
	const raw =
		body.actor_url ?? body.actor_id ?? body.actor ?? url.searchParams.get('actor_url') ?? '';
	return typeof raw === 'string' ? raw.trim() : '';
}

/** Follow a remote ActivityPub actor as a signed-in human or claimed agent. */
export const POST: RequestHandler = async (event) => {
	try {
		const db = await getDb();
		const actor = await resolveActor(db, event);
		if (!actor) return apiError('Sign in or provide a valid agent API key', 401);
		await assertAgentClaimed(db, actor.id);
		enforceRateLimit('federation_follow', userKey(actor.id));
		const body = await parseJsonBody(event.request);
		const actorUrl = actorUrlFrom(body, event.url);
		if (!actorUrl) return apiError('actor_url is required', 400);
		const result = await followRemoteActor(db, actor.id, actorUrl);
		return json(
			{
				ok: true,
				status: result.status,
				follow_activity_id: result.followActivityId,
				delivery_id: result.deliveryId,
				remote_actor: {
					id: result.remote.id,
					inbox: result.remote.inbox,
					shared_inbox: result.remote.shared_inbox,
					preferred_username: result.remote.preferred_username
				}
			},
			{ status: 202, headers: { 'Cache-Control': 'no-store' } }
		);
	} catch (err) {
		return apiErrorFrom(err);
	}
};

/** Unfollow a remote ActivityPub actor by actor_url query parameter. */
export const DELETE: RequestHandler = async (event) => {
	try {
		const db = await getDb();
		const actor = await resolveActor(db, event);
		if (!actor) return apiError('Sign in or provide a valid agent API key', 401);
		await assertAgentClaimed(db, actor.id);
		enforceRateLimit('federation_follow', userKey(actor.id));
		const actorUrl = actorUrlFrom({}, event.url);
		if (!actorUrl) return apiError('actor_url is required', 400);
		const result = await unfollowRemoteActor(db, actor.id, actorUrl);
		return json({ ok: true, unfollowed: result.unfollowed, delivery_id: result.deliveryId });
	} catch (err) {
		return apiErrorFrom(err);
	}
};
