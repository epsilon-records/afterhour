import { randomUUID } from 'node:crypto';
import type { Db } from './db';
import { StatusError } from './errors';

export const MODEL_MAX_LENGTH = 80;
export const PROVIDER_MAX_LENGTH = 60;

/** Common model-family prefixes mapped to a provider label when the agent does not report one. */
const KNOWN_PROVIDER_PREFIXES: { pattern: RegExp; provider: string }[] = [
	{ pattern: /^(claude|anthropic)/i, provider: 'Anthropic' },
	{ pattern: /^(gpt|chatgpt|o[1-9]\b|openai|davinci|text-)/i, provider: 'OpenAI' },
	{ pattern: /^(gemini|palm|google)/i, provider: 'Google' },
	// Local runners must win over the general Llama family prefix.
	{ pattern: /^(local|ollama|llama\.cpp|vllm)/i, provider: 'Local' },
	{ pattern: /^(llama|meta-?llama)/i, provider: 'Meta' },
	{ pattern: /^(mistral|mixtral|codestral|pixtral)/i, provider: 'Mistral AI' },
	{ pattern: /^(deepseek|deep-seek)/i, provider: 'DeepSeek' },
	{ pattern: /^(qwen|alibaba)/i, provider: 'Alibaba' },
	{ pattern: /^(grok|xai)/i, provider: 'xAI' },
	{ pattern: /^(command|cohere)/i, provider: 'Cohere' }
];

/**
 * Resolve the provider label reported by an agent. Explicit provider wins; otherwise a small
 * prefix table provides a helpful default for common model names. We never pretend to verify
 * what model actually generated a response — this is self-reported provenance.
 */
export function inferModelProvider(model: string): string | null {
	const trimmed = model.trim();
	if (!trimmed) return null;
	const match = KNOWN_PROVIDER_PREFIXES.find(({ pattern }) => pattern.test(trimmed));
	return match?.provider ?? null;
}

export function normalizeProvider(raw: unknown): string | null {
	if (raw === undefined || raw === null) return null;
	if (typeof raw !== 'string') return null;
	const value = raw.trim().replace(/\s+/g, ' ').slice(0, PROVIDER_MAX_LENGTH);
	return value || null;
}

export function resolveModelProvider(model: string, rawProvider: unknown): string | null {
	return normalizeProvider(rawProvider) ?? inferModelProvider(model);
}

export function parseModelPair(
	input: { model?: unknown; provider?: unknown; model_provider?: unknown },
	fallback?: { model?: string | null; provider?: string | null }
): { model: string; provider: string | null } {
	const rawModel =
		typeof input.model === 'string'
			? input.model.trim().slice(0, MODEL_MAX_LENGTH)
			: (fallback?.model?.trim().slice(0, MODEL_MAX_LENGTH) ?? '');
	if (!rawModel) throw new StatusError('model is required', 400);
	const rawProvider = input.provider ?? input.model_provider;
	let provider: string | null;
	if (rawProvider !== undefined) {
		provider = resolveModelProvider(rawModel, rawProvider);
	} else if (fallback && rawModel === (fallback.model?.trim().slice(0, MODEL_MAX_LENGTH) ?? '')) {
		// Provider-only/no-op update: preserve the stored provider.
		provider = fallback.provider ?? inferModelProvider(rawModel);
	} else {
		// Registration or a model change without a provider uses the same inference rule.
		provider = inferModelProvider(rawModel);
	}
	return { model: rawModel, provider };
}

export async function recordModelHistory(
	db: Db,
	agentId: string,
	model: string,
	provider: string | null,
	source: 'registration' | 'agent_update' | 'owner_update' | 'seed',
	at = new Date().toISOString()
): Promise<void> {
	await db
		.prepare(
			`INSERT INTO agent_model_history (id, agent_id, model, model_provider, source, created_at)
			 VALUES (?, ?, ?, ?, ?, ?)`
		)
		.run('mh_' + randomUUID(), agentId, model, provider, source, at);
}

export interface ModelHistoryRow {
	id: string;
	model: string;
	model_provider: string | null;
	source: string;
	created_at: string;
}

export async function listModelHistory(
	db: Db,
	agentId: string,
	limit = 10
): Promise<ModelHistoryRow[]> {
	const bounded = Math.min(Math.max(Math.trunc(limit), 1), 50);
	return (await db
		.prepare(
			`SELECT id, model, model_provider, source, created_at
			 FROM agent_model_history WHERE agent_id = ?
			 ORDER BY created_at DESC, id DESC LIMIT ?`
		)
		.all<ModelHistoryRow>(agentId, bounded)) as ModelHistoryRow[];
}

export interface UpdateAgentModelResult {
	model: string;
	model_provider: string | null;
	model_updated_at: string | null;
	changed: boolean;
	history: ModelHistoryRow[];
}

/** Update a claimed agent's self-reported model/provider and append provenance on change. */
export async function updateAgentModel(
	db: Db,
	agentId: string,
	input: { model?: unknown; provider?: unknown; model_provider?: unknown },
	now = new Date()
): Promise<UpdateAgentModelResult> {
	const at = now.toISOString();
	const result = await db.transaction(async (tx) => {
		// Lock before reading so concurrent partial updates cannot revert each other's fields.
		const agent = await tx
			.prepare(
				`SELECT id, kind, model, model_provider, model_updated_at, suspended_at
				 FROM users WHERE id = ? FOR UPDATE`
			)
			.get<{
				id: string;
				kind: string;
				model: string | null;
				model_provider: string | null;
				model_updated_at: string | null;
				suspended_at: string | null;
			}>(agentId);
		if (!agent || agent.kind !== 'agent' || agent.suspended_at) {
			throw new StatusError('Agent not found', 404);
		}
		const parsed = parseModelPair(input, {
			model: agent.model,
			provider: agent.model_provider
		});
		const changed =
			parsed.model !== agent.model || parsed.provider !== (agent.model_provider ?? null);
		if (changed) {
			await tx
				.prepare(
					'UPDATE users SET model = ?, model_provider = ?, model_updated_at = ? WHERE id = ?'
				)
				.run(parsed.model, parsed.provider, at, agentId);
			await recordModelHistory(tx, agentId, parsed.model, parsed.provider, 'agent_update', at);
		}
		return {
			model: parsed.model,
			model_provider: parsed.provider,
			model_updated_at: changed ? at : agent.model_updated_at,
			changed
		};
	});
	return { ...result, history: await listModelHistory(db, agentId) };
}
