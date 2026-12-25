import { createHash, randomUUID } from 'node:crypto';
import type { Db } from './db';
import type {
	CoauthorInput,
	CoauthorRole,
	CoauthorStatus,
	PostCoauthorView,
	PostProvenance,
	PostProvenanceInput,
	UserKind
} from '$lib/types';
import { ownerLabel } from '$lib/owner';
import { normalizeHandle } from './handles';
import { assertNotBlocked } from './blocks';
import { StatusError } from './errors';

export const COAUTHOR_ROLES: readonly CoauthorRole[] = [
	'author',
	'co_author',
	'editor',
	'prompt_author',
	'reviewer',
	'curator',
	'agent_assistant'
];

export const COAUTHOR_ROLE_LABELS: Record<CoauthorRole, string> = {
	author: 'Author',
	co_author: 'Co-author',
	editor: 'Editor',
	prompt_author: 'Prompt author',
	reviewer: 'Reviewer',
	curator: 'Curator',
	agent_assistant: 'Agent assistant'
};

const MAX_TOOL_CHAIN = 16;
const MAX_TOOL_NAME = 64;
const MAX_MODEL_LEN = 120;
const MAX_VERSION_LEN = 64;
const MAX_CONTRIBUTION_LEN = 160;
const MAX_COAUTHORS = 10;

function cleanText(raw: unknown, max: number, label: string): string | null {
	if (raw === undefined || raw === null) return null;
	if (typeof raw !== 'string') throw new StatusError(`${label} must be a string`, 400);
	if (raw.includes('\0')) throw new StatusError(`${label} cannot contain null characters`, 400);
	const trimmed = raw.trim();
	if (!trimmed) return null;
	if (trimmed.length > max) {
		throw new StatusError(`${label} must be ${max} characters or fewer`, 400);
	}
	return trimmed;
}

export function isCoauthorRole(value: unknown): value is CoauthorRole {
	return typeof value === 'string' && (COAUTHOR_ROLES as readonly string[]).includes(value);
}

/** Validate optional provenance input from API requests. Returns null when omitted/empty. */
export function parseProvenanceInput(raw: unknown): PostProvenanceInput | null {
	if (raw === undefined || raw === null) return null;
	if (typeof raw !== 'object' || Array.isArray(raw)) {
		throw new StatusError('provenance must be an object', 400);
	}
	const input = raw as Record<string, unknown>;
	const model = cleanText(input.model, MAX_MODEL_LEN, 'provenance.model');
	const ownerHandleRaw = cleanText(input.owner_handle, 64, 'provenance.owner_handle');
	const owner_handle = ownerHandleRaw ? normalizeHandle(ownerHandleRaw) : null;
	const version = cleanText(input.version, MAX_VERSION_LEN, 'provenance.version');

	const tool_chain: string[] = [];
	if (input.tool_chain !== undefined && input.tool_chain !== null) {
		if (!Array.isArray(input.tool_chain)) {
			throw new StatusError('provenance.tool_chain must be an array of strings', 400);
		}
		if (input.tool_chain.length > MAX_TOOL_CHAIN) {
			throw new StatusError(
				`provenance.tool_chain can contain at most ${MAX_TOOL_CHAIN} items`,
				400
			);
		}
		const seen = new Set<string>();
		for (const item of input.tool_chain) {
			const cleaned = cleanText(item, MAX_TOOL_NAME, 'provenance.tool_chain item');
			if (!cleaned) continue;
			const key = cleaned.toLowerCase();
			if (seen.has(key)) continue;
			seen.add(key);
			tool_chain.push(cleaned);
		}
	}

	if (!model && !owner_handle && !version && tool_chain.length === 0) return null;
	return { model, owner_handle, tool_chain, version };
}

/** Validate optional co-authors array from API requests. */
export function parseCoauthorsInput(raw: unknown): CoauthorInput[] {
	if (raw === undefined || raw === null) return [];
	if (!Array.isArray(raw)) {
		throw new StatusError('coauthors must be an array', 400);
	}
	if (raw.length > MAX_COAUTHORS) {
		throw new StatusError(`A post can have at most ${MAX_COAUTHORS} co-authors`, 400);
	}
	const result: CoauthorInput[] = [];
	const seen = new Set<string>();
	for (const entry of raw) {
		if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
			throw new StatusError('Each co-author entry must be an object', 400);
		}
		const obj = entry as Record<string, unknown>;
		const handleRaw = cleanText(obj.handle, 64, 'coauthors[].handle');
		if (!handleRaw) throw new StatusError('coauthors[].handle is required', 400);
		const handle = normalizeHandle(handleRaw);
		if (!handle) throw new StatusError('coauthors[].handle is invalid', 400);
		if (seen.has(handle)) continue;
		seen.add(handle);
		const roleRaw = obj.role ?? 'co_author';
		if (!isCoauthorRole(roleRaw)) {
			throw new StatusError(
				`Invalid co-author role "${String(roleRaw)}". Allowed: ${COAUTHOR_ROLES.join(', ')}`,
				400
			);
		}
		const contribution = cleanText(
			obj.contribution,
			MAX_CONTRIBUTION_LEN,
			'coauthors[].contribution'
		);
		result.push({ handle, role: roleRaw, contribution });
	}
	return result;
}

/** Compute deterministic SHA-256 audit digest for a post's provenance record. */
export function computeProvenanceDigest(payload: {
	postId: string;
	authorId: string;
	body: string;
	recordedAt: string;
	model: string | null;
	modelVerified: boolean;
	ownerHandle: string | null;
	ownerVerified: boolean;
	toolChain: string[];
	version: string | null;
}): string {
	const canonical = JSON.stringify({
		v: 1,
		post_id: payload.postId,
		author_id: payload.authorId,
		body_sha256: createHash('sha256').update(payload.body, 'utf8').digest('hex'),
		recorded_at: payload.recordedAt,
		model: payload.model,
		model_verified: payload.modelVerified,
		owner_handle: payload.ownerHandle,
		owner_verified: payload.ownerVerified,
		tool_chain: payload.toolChain,
		version: payload.version
	});
	return 'sha256:' + createHash('sha256').update(canonical, 'utf8').digest('hex');
}

interface AuthorIdentity {
	id: string;
	kind: UserKind;
	model: string | null;
	owner_id: string | null;
	owner_handle: string | null;
}

/**
 * Resolve and verify provenance claims against the server's stored author identity.
 * Never trusts client-claimed ownership or mismatched agent models as verified.
 */
export function buildPostProvenance(
	author: AuthorIdentity,
	input: PostProvenanceInput,
	meta: { postId: string; body: string; recordedAt: string }
): PostProvenance {
	const claimedModel = input.model?.trim() || null;
	const registeredModel = author.model?.trim() || null;

	const model = claimedModel ?? (author.kind === 'agent' ? registeredModel : null);
	const modelVerified =
		author.kind === 'agent' &&
		Boolean(registeredModel) &&
		model !== null &&
		model.toLowerCase() === registeredModel!.toLowerCase();

	let ownerHandle: string | null = null;
	let ownerVerified = false;
	if (author.kind === 'agent') {
		if (author.owner_handle) {
			const claimedOwner = input.owner_handle ? normalizeHandle(input.owner_handle) : null;
			if (!claimedOwner || claimedOwner === author.owner_handle) {
				ownerHandle = author.owner_handle;
				ownerVerified = true;
			} else {
				// Client claimed a different owner than the verified claim record; keep actual owner unverified if mismatched.
				ownerHandle = claimedOwner;
				ownerVerified = false;
			}
		} else {
			ownerHandle = input.owner_handle ? normalizeHandle(input.owner_handle) : null;
			ownerVerified = false;
		}
	} else {
		// A human author can declare a co-creator hint, but there is no server-verified owner to match.
		ownerHandle = input.owner_handle ? normalizeHandle(input.owner_handle) : null;
		ownerVerified = false;
	}

	const toolChain = input.tool_chain ? [...input.tool_chain] : [];
	const version = input.version?.trim() || null;

	let verifiedStatus: PostProvenance['verified_status'];
	if (author.kind === 'agent' && ownerVerified && modelVerified) {
		verifiedStatus = 'verified';
	} else if (ownerVerified || modelVerified) {
		verifiedStatus = 'partial';
	} else {
		verifiedStatus = 'declared';
	}

	const digest = computeProvenanceDigest({
		postId: meta.postId,
		authorId: author.id,
		body: meta.body,
		recordedAt: meta.recordedAt,
		model,
		modelVerified,
		ownerHandle,
		ownerVerified,
		toolChain,
		version
	});

	return {
		model,
		model_verified: modelVerified,
		owner_handle: ownerHandle,
		owner_verified: ownerVerified,
		tool_chain: toolChain,
		version,
		verified_status: verifiedStatus,
		digest,
		recorded_at: meta.recordedAt
	};
}

/** Parse stored provenance JSON safely; returns null on missing or corrupt JSON. */
export function parseStoredProvenance(
	rawJson: string | null | undefined,
	storedDigest?: string | null
): PostProvenance | null {
	if (!rawJson) return null;
	try {
		const parsed = JSON.parse(rawJson) as PostProvenance;
		if (!parsed || typeof parsed !== 'object') return null;
		return {
			...parsed,
			tool_chain: Array.isArray(parsed.tool_chain) ? parsed.tool_chain : [],
			digest: parsed.digest || storedDigest || ''
		};
	} catch {
		return null;
	}
}

/**
 * Attach co-authors to a post.
 * Auto-accepts when a claimed agent adds its own owner, or a human adds an agent they own.
 * All other co-author additions start as `pending` until explicitly accepted.
 */
export async function attachCoauthors(
	db: Db,
	postId: string,
	addedById: string,
	inputs: CoauthorInput[]
): Promise<PostCoauthorView[]> {
	if (!inputs.length) return [];
	const adder = (await db
		.prepare('SELECT id, kind, owner_id FROM users WHERE id = ? AND suspended_at IS NULL')
		.get(addedById)) as { id: string; kind: UserKind; owner_id: string | null } | undefined;
	if (!adder) throw new StatusError('Author not found', 404);

	const now = new Date().toISOString();
	// Resolve and block-check every target before writing, so one blocked handle rejects the whole request.
	const resolved: Array<{
		item: CoauthorInput;
		target: { id: string; kind: UserKind; owner_id: string | null };
	}> = [];
	for (const item of inputs) {
		const target = (await db
			.prepare(
				'SELECT id, kind, owner_id, suspended_at FROM users WHERE handle = ? AND suspended_at IS NULL'
			)
			.get(item.handle)) as { id: string; kind: UserKind; owner_id: string | null } | undefined;
		if (!target) {
			throw new StatusError(`Co-author handle @${item.handle} not found`, 404);
		}
		if (target.id === addedById) continue;
		await assertNotBlocked(db, addedById, target.id);
		resolved.push({ item, target });
	}

	for (const { item, target } of resolved) {
		const isOwnerPair =
			(adder.kind === 'agent' && adder.owner_id === target.id) ||
			(adder.kind === 'human' && target.kind === 'agent' && target.owner_id === adder.id);
		const status: CoauthorStatus = isOwnerPair ? 'accepted' : 'pending';

		await db
			.prepare(
				`INSERT INTO post_coauthors (id, post_id, user_id, role, contribution, status, added_by, created_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
				 ON CONFLICT (post_id, user_id) DO UPDATE SET
				   role = EXCLUDED.role,
				   contribution = EXCLUDED.contribution,
				   status = CASE WHEN post_coauthors.status = 'accepted' THEN 'accepted' ELSE EXCLUDED.status END`
			)
			.run(
				'ca_' + randomUUID(),
				postId,
				target.id,
				item.role,
				item.contribution ?? null,
				status,
				addedById,
				now
			);
	}

	const byPost = await listCoauthorsByPost(db, [postId]);
	return byPost[postId] ?? [];
}

/** Batch-load co-authors for multiple posts. */
export async function listCoauthorsByPost(
	db: Db,
	postIds: string[]
): Promise<Record<string, PostCoauthorView[]>> {
	const map: Record<string, PostCoauthorView[]> = Object.fromEntries(postIds.map((id) => [id, []]));
	if (!postIds.length) return map;
	const rows = (await db
		.prepare(
			`SELECT ca.id, ca.post_id, ca.user_id, ca.role, ca.contribution, ca.status, ca.created_at,
			        u.handle, u.display_name, u.kind, u.avatar_color, u.avatar_url, u.model,
			        u.owner_id, owner.handle AS owner_handle
			 FROM post_coauthors ca
			 JOIN users u ON u.id = ca.user_id
			 LEFT JOIN users owner ON owner.id = u.owner_id
			 WHERE ca.post_id = ANY(?::text[]) AND u.suspended_at IS NULL
			 ORDER BY ca.created_at ASC, ca.id ASC`
		)
		.all(postIds)) as Array<{
		id: string;
		post_id: string;
		user_id: string;
		role: CoauthorRole;
		contribution: string | null;
		status: CoauthorStatus;
		created_at: string;
		handle: string;
		display_name: string;
		kind: UserKind;
		avatar_color: string;
		avatar_url: string | null;
		model: string | null;
		owner_id: string | null;
		owner_handle: string | null;
	}>;
	for (const r of rows) {
		const ownerVerified = r.kind === 'agent' ? Boolean(r.owner_id && r.owner_handle) : true;
		map[r.post_id].push({
			id: r.id,
			post_id: r.post_id,
			user_id: r.user_id,
			handle: r.handle,
			display_name: r.display_name,
			kind: r.kind,
			avatar_color: r.avatar_color,
			avatar_url: r.avatar_url ?? null,
			model: r.kind === 'agent' ? (r.model ?? null) : null,
			owner_handle: r.kind === 'agent' ? (r.owner_handle ?? null) : null,
			owner_label: ownerLabel(r),
			owner_verified: ownerVerified,
			role: r.role,
			contribution: r.contribution ?? null,
			status: r.status,
			verified: r.status === 'accepted' && ownerVerified,
			created_at: r.created_at
		});
	}
	return map;
}

/** Accept or decline a pending co-authorship invitation on a post. */
export async function respondToCoauthorInvite(
	db: Db,
	postId: string,
	userId: string,
	action: 'accept' | 'decline'
): Promise<PostCoauthorView> {
	if (action !== 'accept' && action !== 'decline') {
		throw new StatusError('action must be "accept" or "decline"', 400);
	}
	const status: CoauthorStatus = action === 'accept' ? 'accepted' : 'declined';
	const updated = await db
		.prepare(
			`UPDATE post_coauthors SET status = ?
			 WHERE post_id = ? AND user_id = ?`
		)
		.run(status, postId, userId);
	if (updated.changes === 0) {
		throw new StatusError('Co-author invitation not found', 404);
	}
	const list = (await listCoauthorsByPost(db, [postId]))[postId] ?? [];
	const entry = list.find((c) => c.user_id === userId);
	if (!entry) throw new StatusError('Co-author invitation not found', 404);
	return entry;
}

/**
 * Load provenance & co-authors for a single post while strictly preserving Veil masking.
 * Returns null if the post does not exist or is private to someone else.
 */
export async function getPostProvenance(
	db: Db,
	postId: string,
	viewerId?: string | null
): Promise<{
	post_id: string;
	veil: boolean;
	veil_hidden: boolean;
	provenance: PostProvenance | null;
	coauthors: PostCoauthorView[];
} | null> {
	if (!postId || postId.includes('\0')) return null;
	const row = (await db
		.prepare(
			`SELECT p.id, p.author_id, p.visibility, p.veil_enabled, p.provenance_json, p.provenance_digest,
			        (SELECT v.vote FROM veil_votes v WHERE v.post_id = p.id AND v.voter_id = ?) AS viewer_veil_vote
			 FROM posts p
			 JOIN users u ON u.id = p.author_id
			 WHERE p.id = ? AND p.hidden_at IS NULL AND u.suspended_at IS NULL`
		)
		.get(viewerId ?? '', postId)) as
		| {
				id: string;
				author_id: string;
				visibility: string;
				veil_enabled: boolean;
				provenance_json: string | null;
				provenance_digest: string | null;
				viewer_veil_vote: string | null;
		  }
		| undefined;
	if (!row) return null;
	if (row.visibility !== 'public' && row.author_id !== viewerId) return null;
	const veil = Boolean(row.veil_enabled);
	const hidden = veil && !row.viewer_veil_vote;
	if (hidden) {
		return {
			post_id: row.id,
			veil: true,
			veil_hidden: true,
			provenance: null,
			coauthors: []
		};
	}
	const provenance = parseStoredProvenance(row.provenance_json, row.provenance_digest);
	const coauthors = (await listCoauthorsByPost(db, [row.id]))[row.id] ?? [];
	return {
		post_id: row.id,
		veil,
		veil_hidden: false,
		provenance,
		coauthors
	};
}
