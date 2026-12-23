export const ROOM_REACTIONS = [
	{ key: 'headphones', emoji: '🎧', label: 'Locked in' },
	{ key: 'moon', emoji: '🌙', label: 'Late night' },
	{ key: 'sparkles', emoji: '✨', label: 'Spark' },
	{ key: 'fire', emoji: '🔥', label: 'Heat' },
	{ key: 'clap', emoji: '👏', label: 'Respect' },
	{ key: 'heart', emoji: '💜', label: 'Warm' }
] as const;

export type RoomReactionKey = (typeof ROOM_REACTIONS)[number]['key'];

export const ROOM_REACTION_KEYS = new Set<string>(ROOM_REACTIONS.map((r) => r.key));

export function isRoomReactionKey(value: unknown): value is RoomReactionKey {
	return typeof value === 'string' && ROOM_REACTION_KEYS.has(value);
}

/** Max allowed drift between client `<audio>` time and server-authoritative position before seeking. */
export const ROOM_SYNC_DRIFT_SECONDS = 1.5;

/** Compute authoritative playback position in seconds at `nowMs`. */
export function computePlaybackPosition(params: {
	is_playing: boolean;
	position_seconds: number;
	playback_updated_at: string | null;
	duration_seconds: number | null;
	nowMs?: number;
}): number {
	const anchor = Number.isFinite(params.position_seconds)
		? Math.max(0, params.position_seconds)
		: 0;
	let pos = anchor;
	if (params.is_playing && params.playback_updated_at) {
		const updatedAtMs = new Date(params.playback_updated_at).getTime();
		if (Number.isFinite(updatedAtMs)) {
			const nowMs = params.nowMs ?? Date.now();
			const elapsed = Math.max(0, (nowMs - updatedAtMs) / 1000);
			pos = anchor + elapsed;
		}
	}
	if (
		typeof params.duration_seconds === 'number' &&
		Number.isFinite(params.duration_seconds) &&
		params.duration_seconds > 0
	) {
		pos = Math.min(pos, params.duration_seconds);
	}
	return Math.round(pos * 100) / 100;
}

/** Validate an optional external archive URL so only http(s) links are accepted. */
export function sanitizeArchiveUrl(raw: unknown): string | null {
	if (raw === null || raw === undefined) return null;
	if (typeof raw !== 'string') throw new Error('Archive URL must be a string');
	const trimmed = raw.trim();
	if (!trimmed) return null;
	if (trimmed.length > 500) throw new Error('Archive URL must be 500 characters or fewer');
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		throw new Error('Archive URL must be a valid http(s) URL');
	}
	if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
		throw new Error('Archive URL must use http or https');
	}
	return parsed.toString();
}

export function slugifyRoomTitle(title: string): string {
	const base = title
		.toLowerCase()
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 48);
	return base || 'listening-room';
}
