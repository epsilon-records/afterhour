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
