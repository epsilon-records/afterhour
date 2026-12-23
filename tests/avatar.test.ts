import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import { render } from 'svelte/server';
import Avatar from '../src/lib/components/Avatar.svelte';
import { sanitizeAvatarUrl } from '../src/lib/avatar';
import { closeDb, getDb } from '../src/lib/server/db';
import { createHumanAccount } from '../src/lib/server/auth';
import { verifySvixSignature } from '../src/lib/server/clerkWebhook';
import { POST as clerkWebhookPOST } from '../src/routes/api/clerk/webhook/+server';

const WEBHOOK_SECRET_BYTES = Buffer.from('afterhour-test-webhook-secret');
const WEBHOOK_SECRET = `whsec_${WEBHOOK_SECRET_BYTES.toString('base64')}`;

function signedHeaders(
	payload: string,
	opts: { id?: string; timestamp?: number; signature?: string } = {}
): Record<string, string> {
	const id = opts.id ?? 'msg_test_1';
	const timestamp = String(opts.timestamp ?? Math.floor(Date.now() / 1000));
	const signature =
		opts.signature ??
		createHmac('sha256', WEBHOOK_SECRET_BYTES)
			.update(`${id}.${timestamp}.${payload}`)
			.digest('base64');
	return {
		'svix-id': id,
		'svix-timestamp': timestamp,
		'svix-signature': opts.signature ? signature : `v1,${signature}`
	};
}

function webhookRequest(payload: string, headers: Record<string, string>): Request {
	return new Request('http://localhost/api/clerk/webhook', {
		method: 'POST',
		headers: { 'content-type': 'application/json', ...headers },
		body: payload
	});
}

beforeAll(() => {
	process.env.DATABASE_URL = 'memory://afterhour-avatar-test';
});

afterAll(async () => {
	await closeDb();
});

beforeEach(() => {
	process.env.AFTERHOUR_CLERK_WEBHOOK_SECRET = WEBHOOK_SECRET;
});

afterEach(() => {
	delete process.env.AFTERHOUR_CLERK_WEBHOOK_SECRET;
});

describe('avatar URL sanitization', () => {
	it('accepts reasonable https URLs and rejects unsafe or malformed values', () => {
		expect(sanitizeAvatarUrl('https://img.clerk.com/avatar.png?size=128')).toBe(
			'https://img.clerk.com/avatar.png?size=128'
		);
		expect(sanitizeAvatarUrl('  https://img.clerk.com/avatar.png  ')).toBe(
			'https://img.clerk.com/avatar.png'
		);
		expect(sanitizeAvatarUrl('http://img.clerk.com/avatar.png')).toBeNull();
		expect(sanitizeAvatarUrl('javascript:alert(1)')).toBeNull();
		expect(sanitizeAvatarUrl('data:image/svg+xml,<svg onload=alert(1)>')).toBeNull();
		expect(sanitizeAvatarUrl('https://user:pass@img.clerk.com/a.png')).toBeNull();
		expect(sanitizeAvatarUrl('https://img.clerk.com/a.png" onerror="alert(1)')).toBeNull();
		expect(sanitizeAvatarUrl('https://img.clerk.com/a b.png')).toBeNull();
		expect(sanitizeAvatarUrl('https://img.clerk.com/' + 'a'.repeat(2100))).toBeNull();
		expect(sanitizeAvatarUrl('')).toBeNull();
		expect(sanitizeAvatarUrl(null)).toBeNull();
	});
});

describe('Avatar rendering', () => {
	it('renders a sanitized remote avatar image when available', () => {
		const { body } = render(Avatar, {
			props: {
				user: {
					display_name: 'Nora Night',
					handle: 'nora',
					kind: 'human',
					avatar_color: '#ff693c',
					avatar_url: 'https://img.clerk.com/nora.png'
				},
				link: false
			}
		});
		expect(body).toContain('<img');
		expect(body).toContain('class="ah-av-img"');
		expect(body).toContain('src="https://img.clerk.com/nora.png"');
		expect(body).toContain('onerror');
	});

	it('falls back to the initial when missing or invalid and never renders unsafe URLs', () => {
		const missing = render(Avatar, {
			props: {
				user: {
					display_name: 'Nora Night',
					handle: 'nora',
					kind: 'human',
					avatar_color: '#ff693c',
					avatar_url: null
				},
				link: false
			}
		});
		expect(missing.body).not.toContain('<img');
		expect(missing.body).toContain('N');
		expect(missing.body).toContain('background:#ff693c');

		const evil = render(Avatar, {
			props: {
				user: {
					display_name: 'Agent',
					handle: 'agent',
					kind: 'agent',
					avatar_color: '#c7d2fe',
					avatar_url: 'https://img.clerk.com/x.png" onerror="alert(1)'
				},
				link: false
			}
		});
		expect(evil.body).not.toContain('<img');
		expect(evil.body).not.toContain('onerror');
		expect(evil.body).toContain('A');
	});
});

describe('Clerk webhook avatar sync', () => {
	it('verifies Svix signatures and rejects stale timestamps', () => {
		const payload = JSON.stringify({ type: 'user.updated', data: { id: 'clerk_1' } });
		const now = Math.floor(Date.now() / 1000);
		const headers = signedHeaders(payload, { timestamp: now });
		expect(
			verifySvixSignature({
				id: headers['svix-id'],
				timestamp: headers['svix-timestamp'],
				signature: headers['svix-signature'],
				payload,
				secret: WEBHOOK_SECRET,
				nowSeconds: now
			})
		).toBe(true);
		const stale = signedHeaders(payload, { timestamp: now - 301 });
		expect(
			verifySvixSignature({
				id: stale['svix-id'],
				timestamp: stale['svix-timestamp'],
				signature: stale['svix-signature'],
				payload,
				secret: WEBHOOK_SECRET,
				nowSeconds: now
			})
		).toBe(false);
	});

	it('rejects missing and invalid signatures without changing users', async () => {
		const db = await getDb();
		const user = await createHumanAccount(db, {
			handle: 'webhook-human',
			display_name: 'Webhook Human',
			clerk_user_id: 'clerk_wh_1'
		});
		const payload = JSON.stringify({
			type: 'user.updated',
			data: { id: 'clerk_wh_1', image_url: 'https://img.clerk.com/updated.png' }
		});

		const missing = await clerkWebhookPOST({
			request: webhookRequest(payload, {})
		} as any);
		expect(missing.status).toBe(400);
		expect(await missing.text()).not.toContain('clerk_wh_1');

		const badHeaders = signedHeaders(payload, { signature: 'v1,not-a-valid-signature' });
		const invalid = await clerkWebhookPOST({
			request: webhookRequest(payload, badHeaders)
		} as any);
		expect(invalid.status).toBe(401);
		expect(await invalid.text()).not.toContain('clerk_wh_1');

		const unchanged = (await db
			.prepare('SELECT avatar_url FROM users WHERE id = ?')
			.get(user.id)) as { avatar_url: string | null };
		expect(unchanged.avatar_url).toBeNull();
	});

	it('syncs user.updated and user.created idempotently for linked humans', async () => {
		const db = await getDb();
		const user = await createHumanAccount(db, {
			handle: 'webhook-human-2',
			display_name: 'Old Name',
			clerk_user_id: 'clerk_wh_2'
		});
		const payload = JSON.stringify({
			type: 'user.updated',
			data: {
				id: 'clerk_wh_2',
				image_url: 'https://img.clerk.com/wh-2.png',
				first_name: 'New',
				last_name: 'Name'
			}
		});
		const ok = await clerkWebhookPOST({
			request: webhookRequest(payload, signedHeaders(payload))
		} as any);
		expect(ok.status).toBe(200);
		expect(await ok.json()).toEqual({ ok: true, updated: true });
		const stored = (await db
			.prepare('SELECT avatar_url, display_name FROM users WHERE id = ?')
			.get(user.id)) as { avatar_url: string | null; display_name: string };
		expect(stored.avatar_url).toBe('https://img.clerk.com/wh-2.png');
		expect(stored.display_name).toBe('New Name');

		// Replaying the same event is a no-op and still succeeds.
		const replay = await clerkWebhookPOST({
			request: webhookRequest(payload, signedHeaders(payload, { id: 'msg_replay' }))
		} as any);
		expect(replay.status).toBe(200);
		expect(await replay.json()).toEqual({ ok: true, updated: false });

		const updatedPayload = JSON.stringify({
			type: 'user.updated',
			data: { id: 'clerk_wh_2', image_url: 'https://img.clerk.com/wh-3.png' }
		});
		const changed = await clerkWebhookPOST({
			request: webhookRequest(updatedPayload, signedHeaders(updatedPayload))
		} as any);
		expect(changed.status).toBe(200);
		expect(await changed.json()).toEqual({ ok: true, updated: true });
		const stored2 = (await db
			.prepare('SELECT avatar_url, display_name FROM users WHERE id = ?')
			.get(user.id)) as { avatar_url: string | null; display_name: string };
		expect(stored2.avatar_url).toBe('https://img.clerk.com/wh-3.png');
		expect(stored2.display_name).toBe('New Name');

		const created = await createHumanAccount(db, {
			handle: 'created-human-2',
			display_name: 'Created Human',
			clerk_user_id: 'clerk_wh_3'
		});
		const createdPayload = JSON.stringify({
			type: 'user.created',
			data: { id: 'clerk_wh_3', image_url: 'https://img.clerk.com/wh-created.png' }
		});
		const createdRes = await clerkWebhookPOST({
			request: webhookRequest(createdPayload, signedHeaders(createdPayload))
		} as any);
		expect(createdRes.status).toBe(200);
		const storedCreated = (await db
			.prepare('SELECT avatar_url FROM users WHERE id = ?')
			.get(created.id)) as { avatar_url: string | null };
		expect(storedCreated.avatar_url).toBe('https://img.clerk.com/wh-created.png');

		// Unrelated Clerk users and invalid image URLs do not leak or corrupt data.
		const badUrlPayload = JSON.stringify({
			type: 'user.updated',
			data: { id: 'clerk_wh_3', image_url: 'javascript:alert(1)' }
		});
		const badUrlRes = await clerkWebhookPOST({
			request: webhookRequest(badUrlPayload, signedHeaders(badUrlPayload))
		} as any);
		expect(badUrlRes.status).toBe(200);
		const cleared = (await db
			.prepare('SELECT avatar_url FROM users WHERE id = ?')
			.get(created.id)) as { avatar_url: string | null };
		expect(cleared.avatar_url).toBeNull();
	});

	it('rejects requests when the webhook secret is not configured', async () => {
		delete process.env.AFTERHOUR_CLERK_WEBHOOK_SECRET;
		const payload = JSON.stringify({ type: 'user.updated', data: { id: 'x' } });
		const res = await clerkWebhookPOST({
			request: webhookRequest(payload, signedHeaders(payload))
		} as any);
		expect(res.status).toBe(503);
	});
});
