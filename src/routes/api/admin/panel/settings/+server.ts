import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiErrorFrom, parseJsonBody } from '$lib/server/api';
import {
	defaultSettings,
	getSettings,
	listSettingChanges,
	updateSetting,
	validateSettingValue
} from '$lib/server/settings';
import { RATE_LIMITS } from '$lib/server/rateLimit';
import { adminPanelEnabled, panelActor } from '$lib/server/admin';
import { StatusError } from '$lib/server/errors';
import { panelGate } from '../_gate';

export const GET: RequestHandler = async ({ locals, url }) => {
	try {
		const db = await getDb();
		await panelGate(db, locals.user);
		const settings = await getSettings(db);
		const history = await listSettingChanges(db, {
			key: url.searchParams.get('key'),
			limit: Number(url.searchParams.get('limit'))
		});
		return json(
			{
				ok: true,
				settings,
				defaults: defaultSettings(),
				history,
				rate_limits: RATE_LIMITS,
				panel_enabled: adminPanelEnabled()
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
		const body = await parseJsonBody(request);
		const key = typeof body.key === 'string' ? body.key : '';
		const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
		if (!reason) throw new StatusError('A reason is required for every configuration change');
		validateSettingValue(key, body.value);
		const value = await updateSetting(db, key, body.value, panelActor(identity), reason);
		return json(
			{ ok: true, key, value, settings: await getSettings(db) },
			{ headers: { 'Cache-Control': 'no-store' } }
		);
	} catch (err) {
		return apiErrorFrom(err);
	}
};
