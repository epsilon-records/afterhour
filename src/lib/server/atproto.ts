import type { Db } from './db';
import type { PostView } from '$lib/types';
import { getPost } from './social';

export const AT_PROTO_POST_COLLECTION = 'app.bsky.feed.post';
export const AT_PROTO_MAX_GRAPHEMES = 300;

export interface AtProtoConfig {
	enabled: boolean;
	pdsUrl: string;
	identifier: string;
	appPassword: string;
	did: string | null;
}

/** Cross-posting is opt-in: it stays disabled unless all required env vars are configured. */
export function getAtProtoConfig(env: NodeJS.ProcessEnv = process.env): AtProtoConfig {
	const flag = (env.AFTERHOUR_ATPROTO_ENABLED ?? '').trim().toLowerCase();
	const pdsUrl = (env.AFTERHOUR_ATPROTO_PDS_URL?.trim() || 'https://bsky.social').replace(
		/\/+$/,
		''
	);
	const identifier = env.AFTERHOUR_ATPROTO_IDENTIFIER?.trim() || '';
	const appPassword = env.AFTERHOUR_ATPROTO_APP_PASSWORD?.trim() || '';
	const did = env.AFTERHOUR_ATPROTO_DID?.trim() || null;
	const enabled = (flag === 'true' || flag === '1') && Boolean(identifier) && Boolean(appPassword);
	return { enabled, pdsUrl, identifier, appPassword, did };
}

function truncateGraphemes(text: string, max = AT_PROTO_MAX_GRAPHEMES): string {
	const chars = Array.from(text);
	if (chars.length <= max) return text;
	return chars.slice(0, max - 1).join('') + '…';
}

export interface AtProtoPostRecord {
	$type: typeof AT_PROTO_POST_COLLECTION;
	text: string;
	createdAt: string;
}

export interface AtProtoCreateRecordInput {
	repo: string;
	collection: typeof AT_PROTO_POST_COLLECTION;
	rkey: string;
	record: AtProtoPostRecord;
}

export class AtProtoPublicBoundaryError extends Error {
	constructor() {
		super('Only public posts can be cross-posted to AT Protocol');
		this.name = 'AtProtoPublicBoundaryError';
	}
}

/**
 * Map an Afterhour public post to an app.bsky.feed.post record without any network I/O.
 * Private posts are rejected so AT Protocol never receives non-public content.
 */
export function mapPostToAtProtoRecord(
	post: Pick<PostView, 'id' | 'body' | 'created_at'> & { visibility?: string | null },
	config: Pick<AtProtoConfig, 'identifier' | 'did'>
): AtProtoCreateRecordInput {
	if (post.visibility && post.visibility !== 'public') throw new AtProtoPublicBoundaryError();
	const text = truncateGraphemes(post.body.trim());
	if (!text) throw new Error('Post body is empty');
	const repo = config.did || config.identifier;
	if (!repo) throw new Error('AT Protocol repo identifier or DID is required');
	const rkey = post.id.replace(/[^a-zA-Z0-9._~-]/g, '-');
	return {
		repo,
		collection: AT_PROTO_POST_COLLECTION,
		rkey,
		record: {
			$type: AT_PROTO_POST_COLLECTION,
			text,
			createdAt: post.created_at
		}
	};
}

export type CrossPostResult =
	| { enabled: false; posted: false; skipped: true; reason: string }
	| { enabled: true; posted: false; skipped: true; reason: string }
	| { enabled: true; posted: true; skipped: false; uri: string; cid: string; rkey: string };

interface FetchLike {
	(input: string | URL, init?: RequestInit): Promise<Response>;
}

export async function crossPostPublicPost(
	db: Db,
	postId: string,
	deps: { env?: NodeJS.ProcessEnv; fetch?: FetchLike } = {}
): Promise<CrossPostResult> {
	const config = getAtProtoConfig(deps.env ?? process.env);
	if (!config.enabled) {
		return {
			enabled: false,
			posted: false,
			skipped: true,
			reason: 'AT Protocol cross-posting disabled (set AFTERHOUR_ATPROTO_ENABLED plus credentials)'
		};
	}
	const post = await getPost(db, postId, null);
	if (!post) return { enabled: true, posted: false, skipped: true, reason: 'Post not found' };
	if (post.visibility !== 'public') {
		return {
			enabled: true,
			posted: false,
			skipped: true,
			reason: 'Only public posts can be cross-posted'
		};
	}
	const request = mapPostToAtProtoRecord(post, config);
	const fetchImpl = deps.fetch ?? globalThis.fetch;
	const sessionRes = await fetchImpl(`${config.pdsUrl}/xrpc/com.atproto.server.createSession`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ identifier: config.identifier, password: config.appPassword })
	});
	if (!sessionRes.ok) {
		throw new Error(`AT Protocol createSession failed (${sessionRes.status})`);
	}
	const session = (await sessionRes.json()) as { accessJwt?: string; did?: string };
	if (!session.accessJwt) throw new Error('AT Protocol session did not include accessJwt');
	const repo = session.did || request.repo;
	const recordRes = await fetchImpl(`${config.pdsUrl}/xrpc/com.atproto.repo.createRecord`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			authorization: `Bearer ${session.accessJwt}`
		},
		body: JSON.stringify({ ...request, repo })
	});
	if (!recordRes.ok) {
		throw new Error(`AT Protocol createRecord failed (${recordRes.status})`);
	}
	const created = (await recordRes.json()) as { uri?: string; cid?: string };
	if (!created.uri) throw new Error('AT Protocol createRecord did not return a uri');
	return {
		enabled: true,
		posted: true,
		skipped: false,
		uri: created.uri,
		cid: created.cid ?? '',
		rkey: request.rkey
	};
}
