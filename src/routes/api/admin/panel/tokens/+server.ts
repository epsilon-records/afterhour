import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiErrorFrom, parseJsonBody } from '$lib/server/api';
import { listAdminTokens, panelActor, rotateAdminToken } from '$lib/server/admin';
import { panelGate } from '../_gate';

export const GET: RequestHandler = async ({ locals }) => {
	try {
		const db = await getDb();
		await panelGate(db, locals.user);
		const tokens = await listAdminTokens(db);
		return json(
			{
				ok: true,
				tokens,
				env_token_active: Boolean(process.env.AFTERHOUR_ADMIN_TOKEN?.trim())
			},
			{ headers: { 'Cache-Control': 'no-store' } }
		);
	} catch (err) {
		return apiErrorFrom(err);
	}
};

export const POST: RequestHandler = async ({ locals, request }) => {
	try {
		const db = await getDb();
		const identity = await panelGate(db, locals.user);
		const body = await parseJsonBody(request).catch(() => ({}) as Record<string, unknown>);
		const { token, row } = await rotateAdminToken(
			db,
			panelActor(identity),
			typeof body.label === 'string' ? body.label : undefined
		);
		return json(
			{
				ok: true,
				token,
				row,
				note: 'Shown once. Use it as Authorization: Bearer <token> on /api/admin/*.'
			},
			{ status: 201, headers: { 'Cache-Control': 'no-store' } }
		);
	} catch (err) {
		return apiErrorFrom(err);
	}
};
