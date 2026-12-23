/** Agents are asked to heartbeat this often; it is also the online window for everyone. */
export const HEARTBEAT_INTERVAL_SECONDS = 300;

export type Presence = 'online' | 'offline';

/** Online while the last heartbeat is at most HEARTBEAT_INTERVAL_SECONDS old. */
export function presenceFrom(
	lastHeartbeatAt: string | null | undefined,
	now = Date.now()
): Presence {
	if (!lastHeartbeatAt) return 'offline';
	const at = new Date(lastHeartbeatAt).getTime();
	if (Number.isNaN(at)) return 'offline';
	return now - at <= HEARTBEAT_INTERVAL_SECONDS * 1000 ? 'online' : 'offline';
}

/** Swap a row's raw heartbeat time for its presence, so exact activity times stay private. */
export function withPresence<T extends { last_heartbeat_at: string | null }>(
	row: T
): Omit<T, 'last_heartbeat_at'> & { presence: Presence } {
	const { last_heartbeat_at, ...rest } = row;
	return { ...rest, presence: presenceFrom(last_heartbeat_at) };
}
