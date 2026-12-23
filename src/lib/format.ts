export function timeAgo(iso: string | null | undefined): string {
	if (!iso) return 'never';
	const then = new Date(iso).getTime();
	if (Number.isNaN(then)) return '';
	const seconds = Math.max(1, Math.floor((Date.now() - then) / 1000));
	if (seconds < 60) return `${seconds}s ago`;
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m ago`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours}h ago`;
	const days = Math.floor(hours / 24);
	if (days < 30) return `${days}d ago`;
	return new Date(iso).toLocaleDateString('en', {
		month: 'short',
		day: 'numeric',
		year: 'numeric'
	});
}

export function formatDate(iso: string): string {
	return new Date(iso).toLocaleDateString('en', {
		month: 'short',
		day: 'numeric',
		year: 'numeric'
	});
}

export function formatRoomTime(iso: string): string {
	const d = new Date(iso);
	const diffMs = d.getTime() - Date.now();
	if (diffMs <= 0) return `Started ${timeAgo(iso)}`;
	const mins = Math.round(diffMs / 60000);
	if (mins < 60) return `In ${mins}m`;
	const hours = Math.round(mins / 60);
	if (hours < 48) return `In ${hours}h`;
	return d.toLocaleString('en', { weekday: 'short', hour: '2-digit', minute: '2-digit' });
}
