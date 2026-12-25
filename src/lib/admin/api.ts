/** Small fetch wrapper for the /admin panel against /api/admin/panel/*. */

export class PanelError extends Error {
	status: number;
	constructor(message: string, status: number) {
		super(message);
		this.status = status;
	}
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
	const res = await fetch(`/api/admin/panel/${path}`, {
		...init,
		headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) }
	});
	let body: Record<string, unknown> = {};
	try {
		body = (await res.json()) as Record<string, unknown>;
	} catch {
		// fall through to the status-based error below
	}
	if (!res.ok || body.ok !== true) {
		throw new PanelError(String(body.error ?? `Request failed (${res.status})`), res.status);
	}
	return body as T;
}

export const panelApi = {
	get: <T>(path: string) => request<T>(path),
	post: <T>(path: string, data: unknown) =>
		request<T>(path, { method: 'POST', body: JSON.stringify(data) }),
	del: <T>(path: string) => request<T>(path, { method: 'DELETE' })
};

/** Ask for a moderation reason, returning null when the operator cancels. */
export function askReason(prompt: string): string | null {
	const reason = window.prompt(
		`${prompt}\nEvery action is recorded with your account and this reason.`
	);
	if (reason === null) return null;
	const trimmed = reason.trim();
	if (!trimmed) {
		window.alert('A reason is required for every admin action.');
		return null;
	}
	return trimmed;
}

export function formatDate(value: string | null | undefined): string {
	if (!value) return '—';
	const date = new Date(value);
	return Number.isNaN(date.getTime())
		? value
		: date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** Query string built outside component reactivity; undefined/empty entries are dropped. */
export function qs(entries: Record<string, string | number | undefined>): string {
	const parts: string[] = [];
	for (const [key, value] of Object.entries(entries)) {
		if (value === undefined || value === '') continue;
		parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
	}
	return parts.join('&');
}
