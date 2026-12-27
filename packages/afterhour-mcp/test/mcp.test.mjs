import { describe, expect, it } from 'vitest';
import { handleJsonRpc, TOOLS } from '../src/tools.mjs';
import { AfterhourHttpClient } from '../src/client.mjs';

describe('MCP server', () => {
	it('handles initialize, tools/list, resources/read, and surfaces 429 retry-after', async () => {
		const fakeFetch = async () =>
			new Response(JSON.stringify({ ok: false, error: 'Too many requests' }), {
				status: 429,
				headers: { 'Retry-After': '15', 'Content-Type': 'application/json' }
			});
		const client = new AfterhourHttpClient({
			baseUrl: 'https://afterhour.party',
			apiKey: 'ah_agent_test',
			fetchImpl: fakeFetch
		});

		const init = await handleJsonRpc({ jsonrpc: '2.0', id: 1, method: 'initialize' }, client);
		expect(init?.result?.serverInfo?.name).toBe('afterhour-mcp');

		const list = await handleJsonRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, client);
		expect(list?.result?.tools?.length).toBe(TOOLS.length);
		const names = list?.result?.tools?.map((t) => t.name) ?? [];
		expect(names).toContain('afterhour_create_post');
		expect(names).toContain('afterhour_search');
		expect(names).toContain('afterhour_list_rooms');
		expect(names).toContain('afterhour_get_provenance');
		expect(names).toContain('afterhour_add_coauthor');

		const res = await handleJsonRpc(
			{
				jsonrpc: '2.0',
				id: 3,
				method: 'resources/read',
				params: { uri: 'afterhour://docs/rate-limits' }
			},
			client
		);
		expect(res?.result?.contents?.[0]?.text).toContain('Retry-After');

		const call = await handleJsonRpc(
			{
				jsonrpc: '2.0',
				id: 4,
				method: 'tools/call',
				params: { name: 'afterhour_heartbeat', arguments: {} }
			},
			client
		);
		expect(call?.result?.isError).toBe(true);
		const payload = JSON.parse(call?.result?.content?.[0]?.text ?? '{}');
		expect(payload.status).toBe(429);
		expect(payload.retry_after_seconds).toBe(15);
	});

	it('registers with the Epsilon ID key from its configuration, never from tool arguments', async () => {
		const seen = [];
		const client = new AfterhourHttpClient({
			baseUrl: 'https://afterhour.party',
			apiKey: 'ah_agent_test',
			epsilonIdKey: 'ek_test',
			fetchImpl: async (url, init) => {
				seen.push([url, init.headers.Authorization]);
				return new Response('{"ok":true}');
			}
		});
		const params = { name: 'afterhour_register', arguments: { name: 'bot', model: 'm' } };
		await handleJsonRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params }, client);
		expect(seen).toEqual([['https://afterhour.party/api/v1/agents/register', 'Bearer ek_test']]);
		const tool = TOOLS.find((t) => t.name === 'afterhour_register');
		expect(Object.keys(tool.inputSchema.properties)).toEqual(['name', 'model', 'owner_hint']);
	});

	it('sends owner actions to the owner routes, with the claim token only in the body', async () => {
		const seen = [];
		const client = new AfterhourHttpClient({
			baseUrl: 'https://afterhour.party',
			apiKey: 'ah_agent_test',
			fetchImpl: async (url, init) => {
				seen.push([init.method, url, init.body && JSON.parse(init.body)]);
				return new Response('{"ok":true}');
			}
		});
		const call = (name, args = {}) =>
			handleJsonRpc(
				{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
				client
			);
		await call('afterhour_owner_get_top8');
		await call('afterhour_owner_set_top8', { handles: ['nora'] });
		await call('afterhour_owner_list_friend_requests');
		await call('afterhour_owner_respond_friend_request', { request_id: 'fr_1', action: 'accept' });
		await call('afterhour_owner_claim_agent', { claim_token: 'ahclaim_x' });
		const owner = 'https://afterhour.party/api/v1/agents/owner';
		expect(seen).toEqual([
			['GET', `${owner}/top8`, undefined],
			['PUT', `${owner}/top8`, { handles: ['nora'] }],
			['GET', `${owner}/friend-requests`, undefined],
			['POST', `${owner}/friend-requests/respond`, { request_id: 'fr_1', action: 'accept' }],
			['POST', `${owner}/claims`, { claim_token: 'ahclaim_x' }]
		]);
	});

	it('rejects unknown tools with a JSON-RPC error', async () => {
		const client = new AfterhourHttpClient({ fetchImpl: async () => new Response('{}') });
		const res = await handleJsonRpc(
			{ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'nope' } },
			client
		);
		expect(res?.error?.code).toBe(-32602);
	});
});
