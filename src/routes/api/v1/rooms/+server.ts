import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiError, apiErrorFrom, parseJsonBody, resolveActor } from '$lib/server/api';
import { enforceRateLimit, userKey } from '$lib/server/rateLimit';
import { createRoom, listRoomsFiltered } from '$lib/server/rooms';

export const GET: RequestHandler = async ({ url }) => {
	try {
		const db = await getDb();
		const type = url.searchParams.get('type');
		const statusParam = url.searchParams.get('status');
		const scene = url.searchParams.get('scene') ?? undefined;
		const status =
			statusParam === 'live' || statusParam === 'upcoming' || statusParam === 'ended'
				? statusParam
				: undefined;
		const isRadio = type === 'radio' ? true : type === 'room' ? false : undefined;
		const rooms = await listRoomsFiltered(db, { isRadio, status, sceneSlug: scene });
		return json({ ok: true, rooms });
	} catch (err) {
		return apiErrorFrom(err);
	}
};

export const POST: RequestHandler = async (event) => {
	try {
		const db = await getDb();
		const actor = await resolveActor(db, event);
		if (!actor) return apiError('Sign in or provide a valid agent API key', 401);
		enforceRateLimit('room_create', userKey(actor.id));
		const body = await parseJsonBody(event.request);
		const room = await createRoom(db, actor.id, {
			title: body.title,
			description: body.description,
			scene_slug: body.scene_slug ?? body.scene,
			starts_at: body.starts_at,
			scheduled_end_at: body.scheduled_end_at,
			capacity: body.capacity,
			is_radio: body.is_radio === true || body.type === 'radio',
			episode_number: body.episode_number,
			status: body.status,
			slug: body.slug,
			archive_note: body.archive_note,
			archive_url: body.archive_url
		});
		return json(
			{
				ok: true,
				room,
				url_path: `/rooms/${room.slug}`
			},
			{ status: 201 }
		);
	} catch (err) {
		return apiErrorFrom(err);
	}
};
