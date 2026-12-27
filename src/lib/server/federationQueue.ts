import { randomUUID } from 'node:crypto';
import type { Db } from './db';

export type FederationProtocol = 'activitypub' | 'atproto';

export const FEDERATION_MAX_DELIVERY_ATTEMPTS = 5;

export interface EnqueueDeliveryInput {
	protocol: FederationProtocol;
	activityId: string | null;
	actorId: string | null;
	targetUrl: string;
	payload: string | null;
	now?: Date;
}

export interface EnqueueDeliveryResult {
	id: string;
	queued: boolean;
}

/** Insert a durable delivery row; duplicate (protocol, activity, target) is a no-op. */
export async function enqueueFederationDelivery(
	db: Db,
	input: EnqueueDeliveryInput
): Promise<EnqueueDeliveryResult> {
	const now = (input.now ?? new Date()).toISOString();
	const id = 'fd_' + randomUUID();
	const result = await db
		.prepare(
			`INSERT INTO federation_deliveries
			 (id, protocol, activity_id, actor_id, target_url, payload, status, attempts,
			  last_error, next_attempt_at, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, NULL, ?, ?)
			 ON CONFLICT DO NOTHING`
		)
		.run(
			id,
			input.protocol,
			input.activityId,
			input.actorId,
			input.targetUrl,
			input.payload,
			now,
			now
		);
	if (result.changes > 0) return { id, queued: true };
	if (input.activityId) {
		const existing = await db
			.prepare(
				`SELECT id FROM federation_deliveries
				 WHERE protocol = ? AND activity_id = ? AND target_url = ? LIMIT 1`
			)
			.get<{ id: string }>(input.protocol, input.activityId, input.targetUrl);
		if (existing) return { id: existing.id, queued: false };
	}
	return { id, queued: false };
}
