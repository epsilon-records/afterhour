// Loaded into every CLI process under test: only the local fake server can be reached.
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
	const url = new URL(input);
	if (url.hostname === '127.0.0.1') return realFetch(input, init);
	const key = new Headers(init?.headers).has('authorization') ? 'with a key' : 'without a key';
	throw new Error(`blocked ${url.origin}${url.pathname} ${key}`);
};
