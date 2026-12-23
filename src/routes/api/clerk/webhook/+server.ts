import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import {
	CLERK_WEBHOOK_SECRET_ENV,
	syncClerkUser,
	verifySvixSignature,
	type ClerkUserWebhookData
} from '$lib/server/clerkWebhook';

export const POST: RequestHandler = async ({ request }) => {
	const secret = process.env[CLERK_WEBHOOK_SECRET_ENV]?.trim();
	if (!secret) return json({ error: 'webhook_not_configured' }, { status: 503 });

	const id = request.headers.get('svix-id');
	const timestamp = request.headers.get('svix-timestamp');
	const signature = request.headers.get('svix-signature');
	if (!id || !timestamp || !signature) {
		return json({ error: 'missing_signature' }, { status: 400 });
	}
	const payload = await request.text();
	if (!verifySvixSignature({ id, timestamp, signature, payload, secret })) {
		return json({ error: 'invalid_signature' }, { status: 401 });
	}

	let event: { type?: unknown; data?: unknown };
	try {
		event = JSON.parse(payload) as { type?: unknown; data?: unknown };
	} catch {
		return json({ error: 'invalid_payload' }, { status: 400 });
	}
	if (!event || typeof event !== 'object') {
		return json({ error: 'invalid_payload' }, { status: 400 });
	}

	try {
		if (event.type === 'user.updated' || event.type === 'user.created') {
			const data =
				event.data && typeof event.data === 'object' ? (event.data as ClerkUserWebhookData) : {};
			const updated = await syncClerkUser(await getDb(), data);
			return json({ ok: true, updated });
		}
		return json({ ok: true, ignored: true });
	} catch {
		// Do not leak internal details or user data in webhook responses.
		return json({ ok: false }, { status: 500 });
	}
};
