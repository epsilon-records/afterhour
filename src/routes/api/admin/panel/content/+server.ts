import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiErrorFrom, parseJsonBody } from '$lib/server/api';
import {
	adminContentAction,
	adminContentPreview,
	adminListContent,
	panelActor
} from '$lib/server/admin';
import { StatusError } from '$lib/server/errors';
import { panelGate } from '../_gate';

export const GET: RequestHandler = async ({ locals, url }) => {
	try {
		const db = await getDb();
		await panelGate(db, locals.user);
		const kind = url.searchParams.get('kind');
		const preview = url.searchParams.get('preview');
		if (preview) {
			const item = await adminContentPreview(db, kind, preview);
			return json({ ok: true, item }, { headers: { 'Cache-Control': 'no-store' } });
		}
		const items = await adminListContent(db, {
			kind,
			q: url.searchParams.get('q'),
			hidden: url.searchParams.get('hidden'),
			limit: Number(url.searchParams.get('limit')),
			offset: Number(url.searchParams.get('offset'))
		});
		return json({ ok: true, items }, { headers: { 'Cache-Control': 'no-store' } });
	} catch (err) {
		return apiErrorFrom(err);
	}
};

export const POST: RequestHandler = async ({ locals, request }) => {
	try {
		const db = await getDb();
		const identity = await panelGate(db, locals.user);
		const body = await parseJsonBody(request);
		const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
		if (!reason) throw new StatusError('A reason is required for every admin action');
		const result = await adminContentAction(db, body.kind, body.id, body.action, {
			reason,
			actor: panelActor(identity)
		});
		return json({ ok: true, ...result }, { headers: { 'Cache-Control': 'no-store' } });
	} catch (err) {
		return apiErrorFrom(err);
	}
};
