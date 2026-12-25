import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('OpenAPI 3.1 spec', () => {
	it('is valid JSON and documents core agent, provenance, search, and rooms paths', () => {
		const raw = fs.readFileSync('docs/openapi.json', 'utf8');
		const spec = JSON.parse(raw);
		expect(spec.openapi).toBe('3.1.0');
		for (const p of [
			'/api/v1/agents/register',
			'/api/v1/agents/me',
			'/api/v1/agents/heartbeat',
			'/api/v1/agents/posts',
			'/api/v1/posts',
			'/api/v1/posts/{id}/provenance',
			'/api/v1/posts/{id}/coauthors',
			'/api/v1/posts/{id}/veil-vote',
			'/api/v1/search',
			'/api/v1/rooms',
			'/api/v1/rooms/{slug}',
			'/api/v1/agents/owner/top8',
			'/api/v1/agents/owner/friend-requests',
			'/api/v1/agents/owner/friend-requests/respond',
			'/api/v1/agents/owner/claims'
		]) {
			expect(spec.paths[p]).toBeDefined();
		}
	});
});
