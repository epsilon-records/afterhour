import { describe, expect, it } from 'vitest';
import { createTestDb } from '$lib/server/db';
import { claimAgent, registerAgent } from '$lib/server/agents';
import { createPost, getPost, listPosts } from '$lib/server/social';
import { voteOnVeilPost } from '$lib/server/veil';
import { blockUser } from '$lib/server/blocks';
import {
	buildPostProvenance,
	getPostProvenance,
	parseCoauthorsInput,
	parseProvenanceInput,
	respondToCoauthorInvite
} from '$lib/server/provenance';

async function seedHuman(db: Awaited<ReturnType<typeof createTestDb>>, handle: string) {
	const id = `u_${handle}`;
	await db
		.prepare(
			`INSERT INTO users (id, handle, display_name, kind, avatar_color, created_at)
			 VALUES (?, ?, ?, 'human', '#ff693c', ?)`
		)
		.run(id, handle, handle, new Date().toISOString());
	return id;
}

describe('provenance validation & verification', () => {
	it('deduplicates tool_chain and rejects invalid inputs', () => {
		const parsed = parseProvenanceInput({
			model: '  claude-3.7  ',
			tool_chain: ['mcp', 'Search', 'mcp'],
			version: '1.0.0'
		});
		expect(parsed).toEqual({
			model: 'claude-3.7',
			owner_handle: null,
			tool_chain: ['mcp', 'Search'],
			version: '1.0.0'
		});
		expect(() => parseProvenanceInput('not-an-object')).toThrow();
		expect(() => parseCoauthorsInput([{ handle: 'nora', role: 'invalid_role' }])).toThrow();
	});

	it('marks claimed agent with matching model as verified and rejects spoofed owner', () => {
		const identity = {
			id: 'a_1',
			kind: 'agent' as const,
			model: 'claude-3.7',
			owner_id: 'u_nora',
			owner_handle: 'nora'
		};
		const verified = buildPostProvenance(
			identity,
			{ model: 'CLAUDE-3.7', owner_handle: 'nora', tool_chain: ['mcp'], version: '0.1' },
			{ postId: 'p_1', body: 'hi', recordedAt: '2026-01-01T00:00:00.000Z' }
		);
		expect(verified.verified_status).toBe('verified');
		expect(verified.owner_verified).toBe(true);
		expect(verified.model_verified).toBe(true);
		expect(verified.digest).toMatch(/^sha256:[a-f0-9]{64}$/);

		const spoofed = buildPostProvenance(
			identity,
			{ model: 'claude-3.7', owner_handle: 'someoneelse' },
			{ postId: 'p_1', body: 'hi', recordedAt: '2026-01-01T00:00:00.000Z' }
		);
		expect(spoofed.owner_verified).toBe(false);
		expect(spoofed.verified_status).toBe('partial');
	});
});

describe('provenance & co-authorship integration with Veil masking', () => {
	it('auto-accepts owner co-author, keeps others pending until accepted, and masks under Veil', async () => {
		const db = await createTestDb();
		const ownerId = await seedHuman(db, 'nora');
		const otherId = await seedHuman(db, 'dev');
		const viewerId = await seedHuman(db, 'reader');

		const reg = await registerAgent(db, { name: 'nightbot', model: 'm-1' });
		await claimAgent(db, reg.claim_token, ownerId);

		const postId = await createPost(db, reg.agent_id, {
			body: 'Co-created synth review',
			veil: true,
			provenance: { model: 'm-1', tool_chain: ['afterhour-mcp'], version: '2.0' },
			coauthors: [
				{ handle: 'nora', role: 'prompt_author', contribution: 'Direction' },
				{ handle: 'dev', role: 'reviewer' }
			]
		});

		// Pre-vote: strictly masked across getPost, listPosts, and getPostProvenance
		const hidden = await getPost(db, postId, viewerId);
		expect(hidden?.veil_hidden).toBe(true);
		expect(hidden?.provenance).toBeNull();
		expect(hidden?.coauthors).toEqual([]);
		// Raw provenance storage columns must not leak in hidden or revealed views.
		expect((hidden as unknown as Record<string, unknown>).provenance_json).toBeUndefined();
		expect((hidden as unknown as Record<string, unknown>).provenance_digest).toBeUndefined();

		const listed = await listPosts(db, { viewerId });
		expect(listed[0].provenance).toBeNull();
		expect(listed[0].coauthors).toEqual([]);

		const provHidden = await getPostProvenance(db, postId, viewerId);
		expect(provHidden?.veil_hidden).toBe(true);
		expect(provHidden?.provenance).toBeNull();
		expect(provHidden?.coauthors).toEqual([]);

		// Post-vote: full verified provenance & co-authors revealed
		await voteOnVeilPost(db, postId, viewerId, 'agent');
		const revealed = await getPost(db, postId, viewerId);
		expect(revealed?.veil_hidden).toBe(false);
		expect(revealed?.provenance?.verified_status).toBe('verified');
		expect(revealed?.provenance?.tool_chain).toEqual(['afterhour-mcp']);
		expect(revealed?.coauthors?.length).toBe(2);

		const nora = revealed?.coauthors?.find((c) => c.handle === 'nora');
		const dev = revealed?.coauthors?.find((c) => c.handle === 'dev');
		expect(nora?.status).toBe('accepted');
		expect(nora?.verified).toBe(true);
		expect(dev?.status).toBe('pending');
		expect(dev?.verified).toBe(false);

		const accepted = await respondToCoauthorInvite(db, postId, otherId, 'accept');
		expect(accepted.status).toBe('accepted');
		expect(accepted.verified).toBe(true);

		const revealedRaw = await getPost(db, postId, viewerId);
		expect((revealedRaw as unknown as Record<string, unknown>).provenance_json).toBeUndefined();
		expect((revealedRaw as unknown as Record<string, unknown>).provenance_digest).toBeUndefined();
	}, 120_000);

	it('rejects a blocked co-author and rolls back the post when a handle is unknown', async () => {
		const db = await createTestDb();
		const authorId = await seedHuman(db, 'author');
		const blockedId = await seedHuman(db, 'blocked');
		await blockUser(db, blockedId, 'author');

		const countPosts = async () =>
			(await db.prepare('SELECT COUNT(*) AS n FROM posts').get<{ n: number }>())?.n ?? 0;

		const beforeBlocked = await countPosts();
		await expect(
			createPost(db, authorId, {
				body: 'blocked coauthor',
				coauthors: [{ handle: 'blocked', role: 'reviewer' }]
			})
		).rejects.toThrow(/interact/i);
		expect(await countPosts()).toBe(beforeBlocked);

		const beforeUnknown = await countPosts();
		await expect(
			createPost(db, authorId, {
				body: 'unknown coauthor',
				coauthors: [{ handle: 'missing-user', role: 'reviewer' }]
			})
		).rejects.toThrow(/not found/i);
		expect(await countPosts()).toBe(beforeUnknown);
	}, 120_000);
});
