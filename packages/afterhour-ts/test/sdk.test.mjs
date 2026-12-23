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
});
