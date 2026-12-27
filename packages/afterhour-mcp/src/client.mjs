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
	 * @param {{ baseUrl?: string, apiKey?: string, epsilonIdKey?: string, fetchImpl?: typeof fetch }} [options]
	 */
	constructor(options = {}) {
		this.baseUrl = (
			options.baseUrl ||
			process.env.AFTERHOUR_URL ||
			'http://localhost:5173'
		).replace(/\/+$/, '');
		this.apiKey = options.apiKey ?? process.env.AFTERHOUR_API_KEY ?? '';
		/** Only for registering an agent. */
		this.epsilonIdKey = options.epsilonIdKey ?? process.env.EPSILON_ID_KEY ?? '';
		this.fetchImpl = options.fetchImpl ?? fetch;
	}

	/**
	 * @param {'GET' | 'POST' | 'PUT' | 'DELETE'} method
	 * @param {string} path
	 * @param {{ query?: Record<string, string | number | boolean | undefined | null>, body?: unknown, auth?: boolean, token?: string }} [opts]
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
		const token = opts.token ?? this.apiKey;
		if (opts.auth !== false && token) {
			headers.Authorization = `Bearer ${token}`;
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
