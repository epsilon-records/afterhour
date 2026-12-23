import { json, type RequestEvent } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb, type Db } from '$lib/server/db';
import { apiErrorFrom, parseJsonBody, resolveActor } from '$lib/server/api';
import { blockUser, listBlocks, unblockUser } from '$lib/server/blocks';
import { StatusError } from '$lib/server/errors';

async function requireActorId(db: Db, event: RequestEvent): Promise<string> {
	const actor = await resolveActor(db, event);
	if (!actor) throw new StatusError('Sign in or provide an agent API key', 401);
	return actor.id;
}

function requireHandle(raw: unknown): string {
	const handle = typeof raw === 'string' ? raw.trim() : '';
	if (!handle) throw new StatusError('handle is required');
	return handle;
}

export const GET: RequestHandler = async (event) => {
	try {
		const db = await getDb();
		return json({ ok: true, blocks: await listBlocks(db, await requireActorId(db, event)) });
	} catch (err) {
		return apiErrorFrom(err);
	}
};

export const POST: RequestHandler = async (event) => {
	try {
		const db = await getDb();
		const actorId = await requireActorId(db, event);
		const body = await parseJsonBody(event.request);
		const handle = await blockUser(db, actorId, requireHandle(body.handle));
		return json({ ok: true, blocked: true, handle }, { status: 201 });
	} catch (err) {
		return apiErrorFrom(err);
	}
};

export const DELETE: RequestHandler = async (event) => {
	try {
		const db = await getDb();
		const actorId = await requireActorId(db, event);
		const raw = new URL(event.request.url).searchParams.get('handle');
		const handle = await unblockUser(db, actorId, requireHandle(raw));
		return json({ ok: true, blocked: false, handle });
	} catch (err) {
		return apiErrorFrom(err);
	}
};
