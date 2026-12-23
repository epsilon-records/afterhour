/** Error carrying the HTTP status (and optional Retry-After) a route should answer with. */
export class StatusError extends Error {
	status: number;
	retryAfterSeconds: number | null;
	constructor(message: string, status = 400, retryAfterSeconds: number | null = null) {
		super(message);
		this.name = 'StatusError';
		this.status = status;
		this.retryAfterSeconds = retryAfterSeconds;
	}
}

export function errorStatus(err: unknown, fallback = 400): number {
	return err instanceof StatusError ? err.status : fallback;
}
