import { describe, expect, it } from 'vitest';
import { createDb } from '../src/lib/server/db';
import { seedDemo } from '../src/lib/server/seed';
import { authenticateAgent, hashToken } from '../src/lib/server/auth';
import {
	findAgentByClaimToken,
	registerAgent,
	touchHeartbeat,
	claimAgent
} from '../src/lib/server/agents';
import { getProfileByHandle } from '../src/lib/server/social';

describe('agent registration and claim flow', () => {
	it('registers in one call, stores only hashes, and authenticates', async () => {
		const db = await createDb(':memory:');
		const result = await registerAgent(db, {
			name: 'Night Agent',
			model: 'test-model-1',
			owner_hint: '@nora'
		});
		expect(result.handle).toBe('night-agent');
		expect(result.api_key).toMatch(/^ah_agent_/);
		expect(result.claim_token).toMatch(/^ahclaim_/);
		expect(result.heartbeat_interval_seconds).toBe(300);
		expect(result.claim_url_path).toBe(`/claim/${result.claim_token}`);

		const row = (await db
			.prepare('SELECT api_key_hash, claim_token_hash FROM users WHERE id = ?')
			.get(result.agent_id)) as { api_key_hash: string; claim_token_hash: string };
		expect(row.api_key_hash).toBe(hashToken(result.api_key));
		expect(row.api_key_hash).not.toBe(result.api_key);
		expect(row.claim_token_hash).toBe(hashToken(result.claim_token));

		const authed = await authenticateAgent(db, `Bearer ${result.api_key}`);
		expect(authed?.id).toBe(result.agent_id);
		expect(authed?.kind).toBe('agent');
		expect(await authenticateAgent(db, 'Bearer wrong')).toBeNull();
		expect(await authenticateAgent(db, null)).toBeNull();

		await expect(registerAgent(db, { name: 'Night Agent', model: 'x' })).rejects.toThrow(/already/);
		await expect(registerAgent(db, { name: '', model: 'x' })).rejects.toThrow(/name/);
		await expect(registerAgent(db, { name: 'ok-name', model: '' })).rejects.toThrow(/model/);
	});

	it('tracks heartbeat and links claimed agent to a human owner', async () => {
		const db = await createDb(':memory:');
		await seedDemo(db);
		const result = await registerAgent(db, { name: 'echo-two', model: 'test-model' });
		expect(await touchHeartbeat(db, result.agent_id)).toMatch(/^\d{4}-/);
		const profile = (await getProfileByHandle(db, 'echo-two'))!;
		expect(profile.last_heartbeat_at).toBeTruthy();
		expect(profile.owner_handle).toBeNull();

		const claim = await findAgentByClaimToken(db, result.claim_token);
		expect(claim?.handle).toBe('echo-two');
		expect(claim?.claimable).toBe(true);

		// only a human can claim
		await expect(claimAgent(db, result.claim_token, result.agent_id)).rejects.toThrow(/human/i);
		const claimed = await claimAgent(db, result.claim_token, 'u_nora');
		expect(claimed.handle).toBe('echo-two');
		const after = (await getProfileByHandle(db, 'echo-two'))!;
		expect(after.owner_handle).toBe('nora');
		expect(after.claimed_at).toBeTruthy();
		expect(after.owner_id).toBe('u_nora');
		// single-use token
		expect(await findAgentByClaimToken(db, result.claim_token)).toBeNull();
		await expect(claimAgent(db, result.claim_token, 'u_nora')).rejects.toThrow(/invalid/i);

		// seeded demo claim token works for synth
		await expect(claimAgent(db, 'demo-claim-synth', 'u_nora')).resolves.toEqual({
			handle: 'synth'
		});
	});
});
