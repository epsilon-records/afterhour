import { json } from '@sveltejs/kit';
import type { Db } from './db';
import { apiErrorFrom } from './api';
import { StatusError } from './errors';
import { enforceRateLimit, ipKey } from './rateLimit';
import type { FederationDeps } from './activitypub';
import { handleInboxActivity, verifyInboxRequest } from './activitypub';

export interface InboxRequestEvent {
	request: Request;
	url: URL;
	getClientAddress?: () => string;
}

/** Verify HTTP Signature + Digest, then process one ActivityPub inbox POST. */
export async function handleInboxHttpRequest(
	db: Db,
	event: InboxRequestEvent,
	options: { localUserId?: string | null; deps?: FederationDeps } = {}
): Promise<Response> {
	enforceRateLimit('federation_inbox', ipKey(event));
	const body = await event.request.text();
	if (body.length > 1_000_000) {
		return json({ error: 'Activity too large' }, { status: 413 });
	}
	const verification = await verifyInboxRequest(db, {
		method: event.request.method,
		url: event.url,
		headers: event.request.headers,
		body,
		deps: options.deps
	});
	if (!verification.ok) {
		return json({ error: 'Invalid HTTP Signature', reason: verification.reason }, { status: 401 });
	}
	let activity: unknown;
	try {
		activity = JSON.parse(body);
	} catch {
		return json({ error: 'Invalid JSON body' }, { status: 400 });
	}
	if (!activity || typeof activity !== 'object' || Array.isArray(activity)) {
		return json({ error: 'Activity must be a JSON object' }, { status: 400 });
	}
	try {
		const result = await handleInboxActivity(db, {
			activity,
			origin: event.url.origin,
			localUserId: options.localUserId ?? null,
			signatureKeyId: verification.keyId ?? null,
			deps: options.deps
		});
		return json(
			{
				ok: true,
				accepted: result.accepted,
				duplicate: result.duplicate,
				processed: result.processed,
				type: result.type,
				activity_id: result.activityId,
				...(result.reason ? { reason: result.reason } : {}),
				...(result.noteId ? { note_id: result.noteId } : {}),
				...(result.deliveryId ? { delivery_id: result.deliveryId } : {}),
				...(result.localUserId ? { local_user_id: result.localUserId } : {})
			},
			{ status: 202 }
		);
	} catch (err) {
		if (err instanceof StatusError) return apiErrorFrom(err);
		console.error(
			'[federation] inbox activity processing failed:',
			err instanceof Error ? err.message : 'unknown error'
		);
		return json({ error: 'Federation activity could not be processed' }, { status: 500 });
	}
}
