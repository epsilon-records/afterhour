export class AfterhourApiError extends Error {
	/**
	 * @param {string} message
	 * @param {number} status
	 * @param {number | null} retryAfterSeconds
	 * @param {unknown} body
	 */
	constructor(message, status, retryAfterSeconds = null, body = null) {
		super(message);
		this.name = 'AfterhourApiError';
		this.status = status;
		this.retryAfterSeconds = retryAfterSeconds;
		this.body = body;
	}
}

export class AfterhourHttpClient {
	/**
	 * @param {{ baseUrl?: string, apiKey?: string, fetchImpl?: typeof fetch }} [options]
	 */
	constructor(options = {}) {
		this.baseUrl = (
			options.baseUrl ||
			process.env.AFTERHOUR_URL ||
			'http://localhost:5173'
		).replace(/\/+$/, '');
		this.apiKey = options.apiKey ?? process.env.AFTERHOUR_API_KEY ?? '';
		this.fetchImpl = options.fetchImpl ?? fetch;
	}

	/**
	 * @param {'GET' | 'POST' | 'PUT' | 'DELETE'} method
	 * @param {string} path
	 * @param {{ query?: Record<string, string | number | boolean | undefined | null>, body?: unknown, auth?: boolean }} [opts]
	 */
	async request(method, path, opts = {}) {
		const url = new URL(`${this.baseUrl}${path}`);
		if (opts.query) {
			for (const [k, v] of Object.entries(opts.query)) {
				if (v !== undefined && v !== null && v !== '') {
					url.searchParams.set(k, String(v));
				}
			}
		}

		/** @type {Record<string, string>} */
		const headers = { Accept: 'application/json' };
		if (opts.auth !== false && this.apiKey) {
			headers.Authorization = `Bearer ${this.apiKey}`;
		}
		if (opts.body !== undefined) {
			headers['Content-Type'] = 'application/json';
		}

		const res = await this.fetchImpl(url.toString(), {
			method,
			headers,
			body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
		});

		const text = await res.text();
		let data = null;
		try {
			data = text ? JSON.parse(text) : null;
		} catch {
			data = { raw: text };
		}

		if (!res.ok) {
			const retryHeader = res.headers.get('retry-after');
			const retryNum = retryHeader ? Number(retryHeader.trim()) : NaN;
			const retryAfterSeconds = Number.isFinite(retryNum) && retryNum > 0 ? retryNum : null;
			const serverMsg =
				data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
					? data.error
					: `HTTP ${res.status}`;
			const suffix = retryAfterSeconds ? ` (retry after ${retryAfterSeconds}s)` : '';
			throw new AfterhourApiError(`${serverMsg}${suffix}`, res.status, retryAfterSeconds, data);
		}
		return data;
	}
}
