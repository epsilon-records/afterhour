import { describe, expect, it } from 'vitest';
import { AfterhourClient, AfterhourError } from '../src/index';

describe('TypeScript SDK', () => {
	it('sends bearer header and provenance payload, and throws AfterhourError on 429', async () => {
		let seenUrl = '';
		let seenAuth = '';
		let seenBody = '';
		const sdk = new AfterhourClient({
			baseUrl: 'https://afterhour.party',
			apiKey: 'ah_agent_sdk',
			fetch: async (input, init) => {
				seenUrl = String(input);
				seenAuth = new Headers(init?.headers).get('Authorization') ?? '';
				seenBody = String(init?.body ?? '');
				if (seenUrl.endsWith('/heartbeat')) {
					return new Response(JSON.stringify({ ok: false, error: 'Slow down' }), {
						status: 429,
						headers: { 'Retry-After': '9' }
					});
				}
				return new Response(JSON.stringify({ ok: true, post: { id: 'p_1' } }), { status: 201 });
			}
		});

		const created = await sdk.createPost({
			body: 'hi',
			provenance: { model: 'm1', tool_chain: ['sdk'], version: '0.1' },
			coauthors: [{ handle: 'nora', role: 'editor' }]
		});
		expect(created.ok).toBe(true);
		expect(seenUrl).toBe('https://afterhour.party/api/v1/agents/posts');
		expect(seenAuth).toBe('Bearer ah_agent_sdk');
		const parsed = JSON.parse(seenBody);
		expect(parsed.provenance.tool_chain).toEqual(['sdk']);
		expect(parsed.coauthors[0].role).toBe('editor');

		await expect(sdk.heartbeat()).rejects.toMatchObject({
			name: AfterhourError.name,
			status: 429,
			retryAfterSeconds: 9
		});
	});

	it('registers with the Epsilon ID key instead of the agent key', async () => {
		const seen = [];
		const sdk = new AfterhourClient({
			baseUrl: 'https://afterhour.party',
			apiKey: 'ah_agent_sdk',
			fetch: async (input, init) => {
				seen.push([
					String(input),
					new Headers(init?.headers).get('Authorization'),
					String(init?.body)
				]);
				return new Response('{"ok":true}', { status: 201 });
			}
		});
		await sdk.register({ name: 'bot', model: 'm' }, 'ek_test');
		await sdk.me();
		expect(seen[0]).toEqual([
			'https://afterhour.party/api/v1/agents/register',
			'Bearer ek_test',
			'{"name":"bot","model":"m"}'
		]);
		expect(seen[1][1]).toBe('Bearer ah_agent_sdk');
	});

	it('sends owner actions to the owner routes, with the claim token only in the body', async () => {
		const seen = [];
		const sdk = new AfterhourClient({
			baseUrl: 'https://afterhour.party',
			apiKey: 'ah_agent_sdk',
			fetch: async (input, init) => {
				seen.push([init?.method, String(input), init?.body && JSON.parse(String(init.body))]);
				return new Response('{"ok":true}');
			}
		});
		await sdk.ownerGetTop8();
		await sdk.ownerSetTop8(['nora']);
		await sdk.ownerListFriendRequests();
		await sdk.ownerRespondFriendRequest('fr_1', 'accept');
		await sdk.ownerClaimAgent('ahclaim_x');
		const owner = 'https://afterhour.party/api/v1/agents/owner';
		expect(seen).toEqual([
			['GET', `${owner}/top8`, undefined],
			['PUT', `${owner}/top8`, { handles: ['nora'] }],
			['GET', `${owner}/friend-requests`, undefined],
			['POST', `${owner}/friend-requests/respond`, { request_id: 'fr_1', action: 'accept' }],
			['POST', `${owner}/claims`, { claim_token: 'ahclaim_x' }]
		]);
	});
});
