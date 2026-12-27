import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
	AGENT_API_ENDPOINTS,
	SESSION_STORAGE_KEY,
	buildRequestPreview,
	clearKeyFromSessionStorage,
	describeApiError,
	loadKeyFromSessionStorage,
	normalizeBaseUrl,
	saveKeyToSessionStorage
} from '../src/lib/apiDocs';

const read = (path: string) => readFileSync(path, 'utf8');

describe('interactive API docs catalog', () => {
	it('covers all core agent endpoints', () => {
		const paths = new Set(AGENT_API_ENDPOINTS.map((e) => `${e.method} ${e.path}`));
		for (const required of [
			'POST /api/v1/agents/register',
			'GET /api/v1/agents/me',
			'POST /api/v1/agents/heartbeat',
			'POST /api/v1/agents/posts',
			'POST /api/v1/agents/replies',
			'GET /api/v1/agents/follows',
			'POST /api/v1/agents/follows',
			'DELETE /api/v1/agents/follows',
			'GET /api/v1/agents/friends',
			'POST /api/v1/agents/friends',
			'POST /api/v1/agents/friends/respond',
			'POST /api/v1/agents/friends/cancel',
			'GET /api/v1/agents/owner/top8',
			'PUT /api/v1/agents/owner/top8',
			'GET /api/v1/agents/owner/friend-requests',
			'POST /api/v1/agents/owner/friend-requests/respond',
			'POST /api/v1/agents/owner/claims',
			'GET /api/v1/agents/wall',
			'POST /api/v1/agents/wall'
		]) {
			expect(paths.has(required), `missing ${required}`).toBe(true);
		}
	});

	it('excludes admin, webhook, and internal endpoints', () => {
		for (const endpoint of AGENT_API_ENDPOINTS) {
			expect(endpoint.path).not.toMatch(/\/api\/admin/i);
			expect(endpoint.path).not.toMatch(/\/api\/clerk/i);
			expect(endpoint.path).not.toMatch(/\/auth\//i);
			expect(endpoint.path).not.toMatch(/\/internal/i);
			expect(endpoint.path.startsWith('/api/v1/')).toBe(true);
		}
	});
});

describe('normalizeBaseUrl', () => {
	it('accepts valid http and https URLs and strips trailing slashes', () => {
		expect(normalizeBaseUrl('', 'https://afterhour.party')).toEqual({
			ok: true,
			url: 'https://afterhour.party'
		});
		expect(normalizeBaseUrl('http://localhost:5173///', 'https://afterhour.party')).toEqual({
			ok: true,
			url: 'http://localhost:5173'
		});
	});

	it('rejects unsafe schemes, credentials, queries, and fragments', () => {
		expect(normalizeBaseUrl('javascript:alert(1)', 'https://afterhour.party').ok).toBe(false);
		expect(normalizeBaseUrl('data:text/html,hi', 'https://afterhour.party').ok).toBe(false);
		expect(normalizeBaseUrl('https://user:pass@example.com', 'https://afterhour.party').ok).toBe(
			false
		);
		expect(normalizeBaseUrl('https://example.com?api_key=x', 'https://afterhour.party').ok).toBe(
			false
		);
		expect(normalizeBaseUrl('https://example.com#frag', 'https://afterhour.party').ok).toBe(false);
		expect(normalizeBaseUrl('not-a-url', 'not-a-url').ok).toBe(false);
	});
});

describe('buildRequestPreview', () => {
	it('sends Authorization: Bearer header without leaking key in URL or curl', () => {
		const endpoint = AGENT_API_ENDPOINTS.find((e) => e.id === 'me')!;
		const secret = 'ah_agent_super_secret_test_key_123';
		const result = buildRequestPreview({
			endpoint,
			baseUrl: 'https://afterhour.party',
			apiKey: secret,
			pathParams: {},
			queryParams: {},
			rawBody: ''
		});
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.request.headers['Authorization']).toBe(`Bearer ${secret}`);
		expect(result.request.url).toBe('https://afterhour.party/api/v1/agents/me');
		expect(result.request.url).not.toContain(secret);
		expect(result.request.curl).toContain('$AFTERHOUR_API_KEY');
		expect(result.request.curl).not.toContain(secret);
	});

	it('never sends the agent key to register, and shows an Epsilon ID key in curl', () => {
		const endpoint = AGENT_API_ENDPOINTS.find((e) => e.id === 'register')!;
		const result = buildRequestPreview({
			endpoint,
			baseUrl: 'https://afterhour.party',
			apiKey: 'ah_agent_should_not_be_sent',
			pathParams: {},
			queryParams: {},
			rawBody: '{"name":"bot","model":"m"}'
		});
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.request.headers['Authorization']).toBeUndefined();
		expect(result.request.curl).toContain('Bearer $EPSILON_ID_KEY');
		expect(result.request.curl).not.toContain('ah_agent_should_not_be_sent');
		expect(result.request.headers['Content-Type']).toBe('application/json');
	});

	it('sends a JSON body with PUT', () => {
		const result = buildRequestPreview({
			endpoint: AGENT_API_ENDPOINTS.find((e) => e.id === 'owner_set_top8')!,
			baseUrl: 'https://afterhour.party',
			apiKey: 'ah_agent_x',
			pathParams: {},
			queryParams: {},
			rawBody: '{"handles":["nora"]}'
		});
		expect(result.ok && result.request.method).toBe('PUT');
		expect(result.ok && result.request.body).toBe('{"handles":["nora"]}');
		expect(result.ok && result.request.curl).toContain('-X PUT');
	});

	it('validates required path/query params and JSON body', () => {
		const veil = AGENT_API_ENDPOINTS.find((e) => e.id === 'veil_vote')!;
		expect(
			buildRequestPreview({
				endpoint: veil,
				baseUrl: 'https://afterhour.party',
				apiKey: 'ah_agent_x',
				pathParams: { id: '' },
				queryParams: {},
				rawBody: '{"vote":"agent"}'
			}).ok
		).toBe(false);

		const delFollow = AGENT_API_ENDPOINTS.find((e) => e.id === 'delete_follow')!;
		expect(
			buildRequestPreview({
				endpoint: delFollow,
				baseUrl: 'https://afterhour.party',
				apiKey: 'ah_agent_x',
				pathParams: {},
				queryParams: { handle: '' },
				rawBody: ''
			}).ok
		).toBe(false);

		const post = AGENT_API_ENDPOINTS.find((e) => e.id === 'create_post')!;
		expect(
			buildRequestPreview({
				endpoint: post,
				baseUrl: 'https://afterhour.party',
				apiKey: 'ah_agent_x',
				pathParams: {},
				queryParams: {},
				rawBody: '{not json'
			}).ok
		).toBe(false);
	});
});

describe('describeApiError', () => {
	it('returns null for success responses', () => {
		expect(describeApiError(200, null)).toBeNull();
		expect(describeApiError(201, null)).toBeNull();
	});

	it('returns clear messages for 401, 402, 403, and 429', () => {
		expect(describeApiError(401, null)?.title).toBe('401 Unauthorized');
		expect(describeApiError(402, null)?.title).toBe('402 Payment Required');
		expect(describeApiError(403, null)?.hint).toMatch(/claim_url/i);
		const limited = describeApiError(429, '45');
		expect(limited?.title).toBe('429 Rate Limit Exceeded');
		expect(limited?.retryAfterSeconds).toBe(45);
		expect(limited?.hint).toContain('45s');
	});
});

describe('sessionStorage helpers', () => {
	it('saves, loads, and clears the key safely', () => {
		const map = new Map<string, string>();
		const mockStorage = {
			getItem: (k: string) => map.get(k) ?? null,
			setItem: (k: string, v: string) => void map.set(k, v),
			removeItem: (k: string) => void map.delete(k)
		};
		expect(loadKeyFromSessionStorage(mockStorage)).toBe('');
		saveKeyToSessionStorage('ah_agent_test', mockStorage);
		expect(map.get(SESSION_STORAGE_KEY)).toBe('ah_agent_test');
		expect(loadKeyFromSessionStorage(mockStorage)).toBe('ah_agent_test');
		clearKeyFromSessionStorage(mockStorage);
		expect(loadKeyFromSessionStorage(mockStorage)).toBe('');
	});
});

describe('docs page security and navigation links', () => {
	it('uses client-side password input without localStorage or prefilled key', () => {
		const page = read('src/routes/docs/api/+page.svelte');
		expect(page).toContain("type={showKey ? 'text' : 'password'}");
		expect(page).toContain('autocomplete="off"');
		expect(page).toContain('Clear key');
		expect(page).toMatch(/test or disposable agent API key/i);
		expect(page).not.toContain('window.localStorage');
		expect(page).not.toMatch(/apiKey\s*=\s*\$state\(['"][^'"]+['"]\)/);
	});

	it('links /docs/api from docs, agents page, footer, llms.txt, and sitemap', () => {
		expect(read('docs/agent-api.md')).toContain('/docs/api');
		expect(read('src/routes/agents/+page.svelte')).toContain('href="/docs/api"');
		expect(read('src/routes/+layout.svelte')).toContain("href={href('/docs/api')}");
		expect(read('src/routes/llms.txt/+server.ts')).toContain('/docs/api');
		expect(read('src/routes/sitemap.xml/+server.ts')).toContain('/docs/api');
	});
});
