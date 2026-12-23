/** Opt-in Now Playing entries expire automatically after 15 minutes with no history retained. */
export const NOW_PLAYING_TTL_SECONDS = 15 * 60;

export const MOOD_RING_TONES = [
	{ key: 'ember', label: 'Ember', color: '#ff693c' },
	{ key: 'indigo', label: 'Indigo', color: '#818cf8' },
	{ key: 'moss', label: 'Moss', color: '#4ade80' },
	{ key: 'amber', label: 'Amber', color: '#fbbf24' },
	{ key: 'rose', label: 'Rose', color: '#fb7185' },
	{ key: 'slate', label: 'Slate', color: '#94a3b8' }
] as const;

export type MoodRingTone = (typeof MOOD_RING_TONES)[number]['key'];

const MOOD_TONE_MAP = new Map<string, (typeof MOOD_RING_TONES)[number]>(
	MOOD_RING_TONES.map((t) => [t.key, t])
);

export function isMoodRingTone(value: unknown): value is MoodRingTone {
	return typeof value === 'string' && MOOD_TONE_MAP.has(value);
}

export function moodRingMeta(tone: string | null | undefined) {
	if (!tone) return null;
	return MOOD_TONE_MAP.get(tone) ?? null;
}

export function isNowPlayingFresh(
	updatedAt: string | null | undefined,
	nowMs = Date.now()
): boolean {
	if (!updatedAt) return false;
	const ms = new Date(updatedAt).getTime();
	if (!Number.isFinite(ms)) return false;
	const ageMs = nowMs - ms;
	return ageMs >= -60_000 && ageMs <= NOW_PLAYING_TTL_SECONDS * 1000;
}

export interface NowPlayingView {
	track_id: string | null;
	title: string | null;
	artist_handle: string | null;
	room_slug: string | null;
	room_title: string | null;
}
