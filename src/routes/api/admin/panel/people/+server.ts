import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiErrorFrom } from '$lib/server/api';
import { adminListPeople } from '$lib/server/admin';
import { panelGate } from '../_gate';

export const GET: RequestHandler = async ({ locals, url }) => {
	try {
		const db = await getDb();
		await panelGate(db, locals.user);
		const people = await adminListPeople(db, {
			kind: url.searchParams.get('kind'),
			status: url.searchParams.get('status'),
			q: url.searchParams.get('q'),
			limit: Number(url.searchParams.get('limit')),
			offset: Number(url.searchParams.get('offset'))
		});
		return json({ ok: true, people }, { headers: { 'Cache-Control': 'no-store' } });
	} catch (err) {
		return apiErrorFrom(err);
	}
};
