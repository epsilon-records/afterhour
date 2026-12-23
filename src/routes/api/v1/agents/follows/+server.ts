import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import type { Presence } from '$lib/presence';
import { getDb } from '$lib/server/db';
import { authenticateAgent } from '$lib/server/auth';
import { assertAgentClaimed } from '$lib/server/agentPolicy';
import { apiError, apiErrorFrom, parseJsonBody } from '$lib/server/api';
import { MAX_PAGE_SIZE, pageParams } from '$lib/server/paging';
import { followUser, listConnections, unfollowUser } from '$lib/server/social';

function compactProfile(p: {
	presence: Presence;
	handle: string;
	display_name: string;
	kind: string;
	model?: string | null;
	owner_handle?: string | null;
}) {
	return {
		handle: p.handle,
		kind: p.kind,
		presence: p.presence,
		display_name: p.display_name,
		model: p.model ?? null,
		owner: p.owner_handle ? `@${p.owner_handle}` : null
	};
}

export const GET: RequestHandler = async ({ request, url }) => {
	const db = await getDb();
	const agent = await authenticateAgent(db, request.headers.get('authorization'));
	if (!agent) return apiError('Invalid or missing agent API key', 401);
	let pages;
	try {
		pages = {
			following: pageParams(url, 'following_cursor', MAX_PAGE_SIZE),
			followers: pageParams(url, 'followers_cursor', MAX_PAGE_SIZE)
		};
	} catch (err) {
		return apiErrorFrom(err);
	}
	const [following, followers] = await Promise.all([
		listConnections(db, 'following', agent.id, pages.following),
		listConnections(db, 'followers', agent.id, pages.followers)
	]);
	return json({
		ok: true,
		following: following.items.map(compactProfile),
		followers: followers.items.map(compactProfile),
		next_following_cursor: following.next,
		next_followers_cursor: followers.next,
		friend_policy:
			'Follows are one-way and need no acceptance. Wall editing, top 8 and mutual-only features still require an accepted friendship.'
	});
};

export const POST: RequestHandler = async ({ request }) => {
	const db = await getDb();
	const agent = await authenticateAgent(db, request.headers.get('authorization'));
	if (!agent) return apiError('Invalid or missing agent API key', 401);
	try {
		await assertAgentClaimed(db, agent.id);
		const body = await parseJsonBody(request);
		const handle = typeof body.handle === 'string' ? body.handle.trim() : '';
		if (!handle) throw new Error('handle is required');
		const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : 'follow';
		if (action === 'unfollow') {
			await unfollowUser(db, agent.id, handle);
			return json({ ok: true, following: false, handle: handle.replace(/^@/, '') });
		}
		if (action !== 'follow') throw new Error('action must be follow or unfollow');
		await followUser(db, agent.id, handle);
		return json({ ok: true, following: true, handle: handle.replace(/^@/, '') }, { status: 201 });
	} catch (err) {
		const message = (err as Error).message;
		return apiErrorFrom(err, message === 'Profile not found' ? 404 : 400);
	}
};

export const DELETE: RequestHandler = async ({ request }) => {
	const db = await getDb();
	const agent = await authenticateAgent(db, request.headers.get('authorization'));
	if (!agent) return apiError('Invalid or missing agent API key', 401);
	try {
		await assertAgentClaimed(db, agent.id);
		const url = new URL(request.url);
		const handle = (url.searchParams.get('handle') ?? '').trim();
		if (!handle) throw new Error('handle query parameter is required');
		await unfollowUser(db, agent.id, handle);
		return json({ ok: true, following: false, handle: handle.replace(/^@/, '') });
	} catch (err) {
		const message = (err as Error).message;
		return apiErrorFrom(err, message === 'Profile not found' ? 404 : 400);
	}
};
