export function clampRatio(ratio: number): number {
	if (!Number.isFinite(ratio)) return 0;
	return Math.max(0, Math.min(1, ratio));
}

export function progressRatio(currentSeconds: number, durationSeconds: number): number {
	if (
		!Number.isFinite(currentSeconds) ||
		!Number.isFinite(durationSeconds) ||
		durationSeconds <= 0
	) {
		return 0;
	}
	return clampRatio(currentSeconds / durationSeconds);
}

export function seekTimeFromRatio(ratio: number, durationSeconds: number): number {
	if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return 0;
	return Math.round(clampRatio(ratio) * durationSeconds * 100) / 100;
}

export function formatTime(seconds: number): string {
	if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
	const whole = Math.floor(seconds);
	const m = Math.floor(whole / 60);
	const s = whole % 60;
	return `${m}:${s.toString().padStart(2, '0')}`;
}

export type PlayOutcome = 'complete' | 'skip';

/** What counts as finishing or skipping a track. */
export const PLAY_OUTCOME = {
	completeRatio: 0.85,
	skipMinSeconds: 1,
	skipMaxSeconds: 30,
	skipMaxRatio: 0.25
} as const;

/**
 * Classify one listen from seconds actually heard (seeking does not count).
 * Anything between an early exit and a near-full listen is deliberately not reported.
 */
export function playOutcome(heardSeconds: number, durationSeconds: number): PlayOutcome | null {
	if (!Number.isFinite(durationSeconds) || durationSeconds <= 0 || !(heardSeconds > 0)) return null;
	const ratio = heardSeconds / durationSeconds;
	if (ratio >= PLAY_OUTCOME.completeRatio) return 'complete';
	return heardSeconds >= PLAY_OUTCOME.skipMinSeconds &&
		heardSeconds < PLAY_OUTCOME.skipMaxSeconds &&
		ratio < PLAY_OUTCOME.skipMaxRatio
		? 'skip'
		: null;
}
