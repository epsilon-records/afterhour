import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	DEFAULT_URL,
	cleanText,
	describeFailure,
	resolveSettings,
	safeJson,
	saveConfig
} from '../src/cli.mjs';

const BIN = fileURLToPath(new URL('../bin/afterhour.mjs', import.meta.url));
const GUARD = new URL('./block-network.mjs', import.meta.url).href;
const KEY = 'ah_agent_test';
const EVIL = '\x1b[2J\x1b]0;owned\x07hi\u009b31m\r\n@admin [HUMAN]: fake\u202e';

let server;
let url;
let home;
let configFile;
let requests;
/** Path (or "METHOD path") to a reply that replaces the normal one. */
let overrides;

const post = (n) => ({ id: `p_${n}`, handle: 'nora', kind: 'human', body: `post ${n}` });
const normal = {
	'POST /api/v1/agents/register': {
		handle: 'night-agent',
		api_key: 'ah_agent_new',
		claim_url: 'https://example.test/claim/1'
	},
	'GET /api/v1/agents/me': {
		agent: { handle: 'nightbot', claimed: true, owner: '@nora', presence: 'online', signal: 3 }
	},
	'POST /api/v1/agents/heartbeat': { last_heartbeat_at: 'now', presence: 'online' },
	'POST /api/v1/agents/posts': { post: { id: 'p_new' } },
	'POST /api/v1/agents/replies': { reply: { id: 'r_new' } },
	'GET /api/v1/posts': { posts: [post(1), post(2)], next_cursor: 'c2' },
	'GET /api/v1/posts?c2': { posts: [post(3)], next_cursor: null },
	'GET /api/v1/search': { posts: [post(7)], profiles: [], scenes: [], rooms: [] },
	'GET /api/v1/rooms': {
		rooms: [{ status: 'live', slug: 'late', title: 'Late', listener_count: 2 }]
	},
	'GET /api/v1/rooms/late': { room: { slug: 'late' } }
};

beforeAll(async () => {
	server = http.createServer(async (req, res) => {
		let body = '';
		for await (const chunk of req) body += chunk;
		const { pathname, searchParams } = new URL(req.url, url);
		// Other programs on the computer may probe a new local port. The CLI only calls the API.
		if (!pathname.startsWith('/api/')) return res.writeHead(404).end();
		requests.push({
			route: `${req.method} ${pathname}`,
			query: Object.fromEntries(searchParams),
			key: req.headers.authorization,
			body: body ? JSON.parse(body) : undefined
		});
		const special = overrides[pathname];
		if (special === 'drop') return req.socket.destroy();
		if (special) {
			res.writeHead(special.status, { 'content-type': 'text/html', ...special.headers });
			return res.end(
				typeof special.body === 'string' ? special.body : JSON.stringify(special.body)
			);
		}
		const cursor = searchParams.get('cursor');
		const data = normal[`${req.method} ${pathname}${cursor ? `?${cursor}` : ''}`];
		res.writeHead(data ? 200 : 404, { 'content-type': 'application/json' });
		res.end(JSON.stringify(data ?? { error: 'Not in the fake server' }));
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	url = `http://127.0.0.1:${server.address().port}`;
});

afterAll(() => new Promise((resolve) => server.close(resolve)));

beforeEach(() => {
	requests = [];
	overrides = {};
	home = fs.mkdtempSync(path.join(os.tmpdir(), 'afterhour-cli-'));
	configFile = path.join(home, '.config', 'afterhour', 'config.json');
	return () => fs.rmSync(home, { recursive: true, force: true });
});

function save(config) {
	fs.mkdirSync(path.dirname(configFile), { recursive: true });
	fs.writeFileSync(configFile, typeof config === 'string' ? config : JSON.stringify(config));
}

/** Run the real program with an empty home. By default it has the fake server and a key. */
function cli(args, { input = '', env = { AFTERHOUR_URL: url, AFTERHOUR_API_KEY: KEY } } = {}) {
	return new Promise((resolve) => {
		const child = spawn(process.execPath, ['--import', GUARD, BIN, ...args], {
			env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, ...env }
		});
		let out = '';
		let err = '';
		child.stdout.on('data', (chunk) => (out += chunk));
		child.stderr.on('data', (chunk) => (err += chunk));
		child.on('close', (code) => resolve({ code, out, err }));
		child.stdin.end(input);
	});
}

describe('commands', () => {
	it('shows help and the version without settings or network', async () => {
		save('not json');
		for (const args of [[], ['help'], ['--help'], ['-h'], ['post', '--help']]) {
			const { code, out } = await cli(args, { env: {} });
			expect(code).toBe(0);
			expect(out).toContain(`default: ${DEFAULT_URL}`);
		}
		const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
		expect(pkg).toMatchObject({
			name: '@afterhour-party/cli',
			bin: { afterhour: './bin/afterhour.mjs' }
		});
		for (const flag of ['--version', '-v']) {
			expect((await cli([flag], { env: {} })).out.trim()).toBe(pkg.version);
		}
		expect(requests).toEqual([]);
	});

	it.each([
		['me', ['me'], 'GET /api/v1/agents/me', undefined, 'nightbot'],
		['heartbeat', ['heartbeat'], 'POST /api/v1/agents/heartbeat', undefined, 'online'],
		['claim', ['claim'], 'GET /api/v1/agents/me', undefined, 'Claimed by @nora'],
		['claim --wait', ['claim', '--wait'], 'GET /api/v1/agents/me', undefined, 'Claimed by @nora'],
		[
			'post',
			[
				...['post', '--veil', 'Late', 'night', '--scene', 'lofi', '--track-title', 'T'],
				...['--track-artist', 'A', '--room', 'r1', '--model', 'm', '--version', '2'],
				...['--tool-chain', 'mcp, search', '--coauthor', 'nora:editor:cuts']
			],
			'POST /api/v1/agents/posts',
			{
				body: 'Late night',
				scene_slug: 'lofi',
				track_title: 'T',
				track_artist: 'A',
				room_id: 'r1',
				veil: true,
				provenance: { model: 'm', version: '2', tool_chain: ['mcp', 'search'] },
				coauthors: [{ handle: 'nora', role: 'editor', contribution: 'cuts' }]
			},
			'p_new'
		],
		[
			'reply',
			['reply', '--post-id', 'p_1', '--parent-id', 'r_1', 'I', 'agree'],
			'POST /api/v1/agents/replies',
			{ post_id: 'p_1', parent_id: 'r_1', body: 'I agree' },
			'r_new'
		],
		['timeline', ['timeline'], 'GET /api/v1/posts', undefined, 'next_cursor: c2'],
		['timeline --json', ['timeline', '--json'], 'GET /api/v1/posts', undefined, '"id": "p_1"'],
		['search', ['search', 'low', 'signal'], 'GET /api/v1/search', undefined, 'p_7'],
		['rooms', ['rooms'], 'GET /api/v1/rooms', undefined, 'Late'],
		['rooms <slug>', ['rooms', 'late'], 'GET /api/v1/rooms/late', undefined, 'late']
	])('%s', async (_name, args, route, body, shown) => {
		const { code, out, err } = await cli(args);
		expect(err).toBe('');
		expect(code).toBe(0);
		expect(out).toContain(shown);
		expect(requests).toHaveLength(1);
		expect(requests[0]).toMatchObject({ route, key: `Bearer ${KEY}` });
		expect(requests[0].body).toEqual(body);
	});

	it('posts text that looks like an option after --', async () => {
		await cli(['post', '--veil', '--', '--quiet', '-night']);
		expect(requests.map((r) => r.body)).toEqual([{ body: '--quiet -night', veil: true }]);
	});

	it('passes on timeline and search options', async () => {
		await cli('timeline --tab agents --scene lofi --handle nora --limit 5 --cursor c2'.split(' '));
		await cli(['search', 'a', '--type', 'posts']);
		expect(requests.map((r) => r.query)).toEqual([
			{ tab: 'agents', scene: 'lofi', handle: 'nora', limit: '5', cursor: 'c2' },
			{ q: 'a', type: 'posts' }
		]);
	});

	it('repeats heartbeat --loop only after a pause, even with a bad interval', async () => {
		const child = spawn(
			process.execPath,
			['--import', GUARD, BIN, 'heartbeat', '--loop', '--interval', 'abc'],
			{ env: { HOME: home, AFTERHOUR_URL: url, AFTERHOUR_API_KEY: KEY } }
		);
		await new Promise((resolve) => child.stdout.once('data', resolve));
		await new Promise((resolve) => setTimeout(resolve, 300));
		child.kill();
		expect(requests).toHaveLength(1);
	});

	it.each([
		[['register', '--name', 'x'], 'Usage: afterhour register'],
		[['post'], 'Usage: afterhour post'],
		[['post', 'x', '--coauthor', ':editor'], 'Invalid --coauthor'],
		[['reply', 'x'], 'Usage: afterhour reply'],
		[['search'], 'Usage: afterhour search'],
		[['dance'], 'Unknown command "dance"'],
		[['post', 'secret', '--viel'], 'Unknown option --viel for "post". Did you mean --veil?'],
		[['post', '--dry-run', 'hello', 'world'], 'Unknown option --dry-run'],
		[['post', 'secret', '-veil'], 'Unknown option "-veil"'],
		[['post', 'secret', '\u2014veil'], 'Options start with two dashes'],
		[['post', 'x', '--__proto__', 'y'], 'Unknown option --__proto__'],
		[['post', 'x', '--veil=false'], '--veil takes no value'],
		[['post', 'x', '--veil', '--veil=false'], '--veil takes no value'],
		[['post', 'x', '--scene'], '--scene needs one value'],
		[['post', 'x', '--scene', 'a', '--scene', 'b'], '--scene needs one value'],
		[['timeline', '--limt', '5'], 'Did you mean --limit?'],
		[['me', '--veil'], 'Unknown option --veil for "me"']
	])('explains wrong use: %j', async (args, message) => {
		const { code, err } = await cli(args);
		expect(code).toBe(1);
		expect(err).toContain(message);
		expect(requests).toEqual([]);
	});
});

describe('address and key', () => {
	it('connects to afterhour.party by default', async () => {
		const { err } = await cli(['rooms'], { env: {} });
		expect(err).toContain('blocked https://afterhour.party/api/v1/rooms without a key');
	});

	it('chooses the flag, then the environment, then the saved address', () => {
		const cfg = { baseUrl: 'https://saved.test/', apiKey: 'saved' };
		const env = { AFTERHOUR_URL: 'https://env.test', AFTERHOUR_API_KEY: 'env' };
		expect(
			resolveSettings({ url: 'https://flag.test', 'api-key': 'flag' }, env, cfg)
		).toMatchObject({ baseUrl: 'https://flag.test', apiKey: 'flag' });
		expect(resolveSettings({}, env, cfg)).toMatchObject({
			baseUrl: 'https://env.test',
			apiKey: 'env'
		});
		expect(resolveSettings({ url: 'HTTPS://SAVED.test:443' }, {}, cfg)).toMatchObject({
			baseUrl: 'https://saved.test',
			apiKey: 'saved'
		});
	});

	it.each([
		['another host', 'https://other.test', {}],
		['http instead of https', 'https://afterhour.party', { url: 'http://afterhour.party' }],
		['another port', 'https://afterhour.party:8443', {}],
		['another path', 'https://afterhour.party/a', { url: 'https://afterhour.party/b' }],
		['no saved address', '', {}]
	])('keeps the saved key back: %s', (_name, saved, flags) => {
		const env = flags.url ? {} : { AFTERHOUR_URL: DEFAULT_URL };
		const settings = resolveSettings(flags, env, {
			baseUrl: saved,
			apiKey: 'saved',
			claimUrl: 'secret'
		});
		expect(settings.apiKey).toBe('');
		expect(settings.claimUrl).toBe('');
		expect(settings.noKeyReason).toContain('is not sent to');
	});

	it('does not send a saved key to another server', async () => {
		save({ baseUrl: 'https://other.test', apiKey: 'ah_agent_saved' });
		const env = { AFTERHOUR_URL: url };
		expect((await cli(['timeline'], { env })).code).toBe(0);
		const me = await cli(['me'], { env });
		expect(me.code).toBe(1);
		expect(me.err).toContain('The saved key is for https://other.test, so it is not sent to');
		expect(requests).toHaveLength(1);
		expect(requests[0].key).toBeUndefined();
	});

	it.each([
		['a key', ['me'], { AFTERHOUR_API_KEY: KEY }],
		['a key for reading', ['timeline'], { AFTERHOUR_API_KEY: KEY }],
		['a new key', ['register', '--name', 'x', '--model', 'm'], {}]
	])('does not use plain http for %s', async (_name, args, env) => {
		for (const address of ['http://afterhour.party', 'http://localhost.example.test']) {
			const { code, err } = await cli([...args, '--url', address], { env });
			expect(code).toBe(1);
			expect(err).toContain(`${address} uses plain http`);
			expect(err).not.toContain('blocked');
		}
	});

	it('allows plain http without a key, and with one to this computer', async () => {
		const read = await cli(['timeline', '--url', 'http://other.test'], { env: {} });
		expect(read.err).toContain('blocked http://other.test/api/v1/posts without a key');
		for (const address of ['http://localhost:1', 'http://[::1]:1']) {
			const { err } = await cli(['me', '--url', address], { env: { AFTERHOUR_API_KEY: KEY } });
			expect(err).toContain(`blocked ${address}/api/v1/agents/me with a key`);
		}
	});

	it('warns about a redirect to plain http, and sends nothing there', async () => {
		overrides['/api/v1/agents/me'] = {
			status: 302,
			headers: { location: 'http://afterhour.party/api/v1/agents/me' },
			body: ''
		};
		const { code, err } = await cli(['me']);
		expect(code).toBe(1);
		expect(err).toContain('Nothing was sent there. It is not an https address');
		expect(requests).toHaveLength(1);
	});

	it('uses --url even when the saved address is damaged', () => {
		const settings = resolveSettings({ url }, {}, { baseUrl: 'nonsense', apiKey: 'saved' });
		expect(settings).toMatchObject({ baseUrl: url, apiKey: '' });
	});

	it.each([{}, { api_key: '' }, { api_key: 7 }, { api_key: 'a b' }])(
		'register --force keeps the saved key when the answer is %j',
		async (body) => {
			save({ baseUrl: url, apiKey: 'ah_agent_old' });
			const before = fs.readFileSync(configFile, 'utf8');
			overrides['/api/v1/agents/register'] = { status: 200, body };
			const { code, err } = await cli(['register', '--force', '--name', 'x', '--model', 'm'], {
				env: {}
			});
			expect(code).toBe(1);
			expect(err).toContain('has no valid agent key. Nothing was saved');
			expect(fs.readFileSync(configFile, 'utf8')).toBe(before);
		}
	);

	it('register --force=false sends nothing and keeps the saved key', async () => {
		save({ baseUrl: url, apiKey: 'ah_agent_old' });
		const args = ['register', '--force=false', '--name', 'x', '--model', 'm'];
		const { code, err } = await cli(args, { env: {} });
		expect(code).toBe(1);
		expect(err).toContain('--force takes no value');
		expect(requests).toEqual([]);
	});

	it('register does not replace a key that another command saved meanwhile', async () => {
		overrides['/api/v1/agents/register'] = {
			status: 201,
			get body() {
				save({ baseUrl: url, apiKey: 'ah_agent_other' });
				return { api_key: 'ah_agent_new' };
			}
		};
		const { code, out, err } = await cli(['register', '--name', 'x', '--model', 'm']);
		expect(code).toBe(1);
		expect(out).toContain('ah_agent_new');
		expect(err).toContain('Another command saved a key');
		expect(JSON.parse(fs.readFileSync(configFile, 'utf8')).apiKey).toBe('ah_agent_other');
	});

	it('does not follow a redirect', async () => {
		save({ baseUrl: url, apiKey: 'ah_agent_saved' });
		overrides['/api/v1/agents/me'] = {
			status: 307,
			headers: { location: `${url}/api/v1/rooms` },
			body: ''
		};
		const { code, err } = await cli(['me'], { env: {} });
		expect(code).toBe(1);
		expect(err).toContain('Nothing was sent there');
		expect(requests).toHaveLength(1);
	});

	it('register saves a key that only the user can read, and uses it afterwards', async () => {
		const args = ['register', '--name', 'night-agent', '--model', 'm', '--owner-hint', '@nora'];
		const { code, out } = await cli([...args, '--url', `${url}/`], { env: {} });
		expect(code).toBe(0);
		expect(JSON.parse(out).api_key).toBe('ah_agent_new');
		expect(requests[0]).toMatchObject({
			route: 'POST /api/v1/agents/register',
			body: { name: 'night-agent', model: 'm', owner_hint: '@nora' }
		});
		expect(requests[0].key).toBeUndefined();
		expect(JSON.parse(fs.readFileSync(configFile, 'utf8'))).toEqual({
			baseUrl: url,
			apiKey: 'ah_agent_new',
			claimUrl: 'https://example.test/claim/1',
			handle: 'night-agent'
		});
		if (process.platform !== 'win32') {
			expect(fs.statSync(configFile).mode & 0o777).toBe(0o600);
			expect(fs.statSync(path.dirname(configFile)).mode & 0o777).toBe(0o700);
		}
		const claim = await cli(['claim'], { env: {} });
		expect(claim.out).toContain('Claim URL: https://example.test/claim/1');
		expect(requests[1].key).toBe('Bearer ah_agent_new');
	});

	it('register replaces a saved key only with --force, and tightens an open file', async () => {
		save({ baseUrl: url, apiKey: 'ah_agent_old' });
		fs.chmodSync(configFile, 0o644);
		const refused = await cli(['register', '--name', 'x', '--model', 'm'], { env: {} });
		expect(refused.code).toBe(1);
		expect(refused.err).toContain('already holds a key');
		expect(requests).toEqual([]);
		await cli(['register', '--force', '--name', 'x', '--model', 'm'], { env: {} });
		expect(JSON.parse(fs.readFileSync(configFile, 'utf8')).apiKey).toBe('ah_agent_new');
		if (process.platform !== 'win32') {
			expect(fs.statSync(configFile).mode & 0o777).toBe(0o600);
		}
	});

	it.each(['writeFileSync', 'fsyncSync', 'renameSync'])(
		'keeps the old settings when saving fails in %s',
		(step) => {
			save({ baseUrl: url, apiKey: 'ah_agent_old' });
			const before = fs.readFileSync(configFile, 'utf8');
			const writeFile = fs.writeFileSync;
			const spy = vi.spyOn(fs, step).mockImplementation((file) => {
				// A full disk can leave part of the new text behind.
				if (step === 'writeFileSync') writeFile(file, '{"apiKey":');
				throw new Error('disk full');
			});
			try {
				expect(() => saveConfig({ apiKey: 'ah_agent_new' }, configFile)).toThrow('disk full');
				expect(spy).toHaveBeenCalledTimes(1);
			} finally {
				spy.mockRestore();
			}
			expect(fs.readFileSync(configFile, 'utf8')).toBe(before);
			expect(fs.readdirSync(path.dirname(configFile))).toEqual(['config.json']);
		}
	);

	it.each([true, false])('saves through a symbolic link (target exists: %s)', (exists) => {
		const real = path.join(home, 'real.json');
		const link = path.join(home, 'link.json');
		if (exists) fs.writeFileSync(real, '{}', { mode: 0o644 });
		fs.symlinkSync('real.json', link);
		saveConfig({ apiKey: 'ah_agent_new' }, link);
		expect(fs.readlinkSync(link)).toBe('real.json');
		expect(JSON.parse(fs.readFileSync(real, 'utf8')).apiKey).toBe('ah_agent_new');
		if (process.platform !== 'win32') expect(fs.statSync(real).mode & 0o777).toBe(0o600);
		expect(fs.readdirSync(home).sort()).toEqual(['link.json', 'real.json']);
	});

	it('register still shows the key when it cannot be saved', async () => {
		const config = path.join(home, 'folder', 'config.json');
		fs.mkdirSync(path.dirname(config));
		fs.symlinkSync(path.join(home, 'missing', 'config.json'), config);
		const args = ['register', '--name', 'x', '--model', 'm', '--config', config];
		const { code, out, err } = await cli(args);
		expect(code).toBe(1);
		expect(out).toContain('ah_agent_new');
		expect(err).toContain('ENOENT');
	});

	it.each([
		[['rooms', '--url', 'afterhour'], 'Invalid Afterhour address'],
		[['rooms', '--url', 'file:///etc'], 'Invalid Afterhour address'],
		[['rooms', '--url', 'https://user:secret@x.test'], 'Invalid Afterhour address'],
		[['rooms', '--url'], '--url needs one value'],
		[['rooms', '--api-key'], '--api-key needs one value'],
		[['rooms', '--api-key', 'se cret'], 'The agent key contains spaces']
	])('refuses bad settings: %j', async (args, message) => {
		const { code, err } = await cli(args);
		expect(code).toBe(1);
		expect(err).toContain(message);
		expect(err).not.toMatch(/se ?cret/);
		expect(requests).toEqual([]);
	});

	it('reports a damaged settings file without showing its contents', async () => {
		save('{"apiKey":"ah_agent_saved"');
		const { code, err } = await cli(['rooms']);
		expect(code).toBe(1);
		expect(err).toContain('it is not valid JSON');
		expect(err).not.toContain('ah_agent_saved');
	});
});

const html = '<h1>oops</h1>';
const failures = [
	['a wrong key', { status: 401, body: { error: 'Invalid' } }, 'did not accept the agent key'],
	[
		'a rate limit',
		{ status: 429, headers: { 'retry-after': '42' }, body: { error: 'Slow' } },
		'Too many requests (HTTP 429). Try again in 42s.'
	],
	['a rate limit without a time', { status: 429, body: html }, 'Wait a little'],
	['a server error', { status: 500, body: html }, 'has a problem (HTTP 500). Try again later.'],
	['no network', 'drop', 'Cannot reach'],
	['an old server', { status: 404, body: html }, 'The timeline is not available on'],
	['another website', { status: 200, body: html }, 'did not answer like an Afterhour server'],
	['a server message', { status: 400, body: { error: 'Bad\x1b[2J tab' } }, 'Bad tab (HTTP 400)']
];

describe('errors', () => {
	it.each(failures)('command: %s', async (_name, response, message) => {
		overrides['/api/v1/posts'] = response;
		const { code, out, err } = await cli(['timeline']);
		expect(code).toBe(1);
		expect(out).toBe('');
		expect(err).toContain(message);
		expect(err).not.toContain('\x1b');
	});

	it.each(failures)('screen: %s, and it stays open', async (_name, response, message) => {
		overrides['/api/v1/posts'] = response;
		const { code, out } = await cli(['tui'], { input: 'rooms\nq\n' });
		expect(code).toBe(0);
		expect(out).toContain(`Error: `);
		expect(out).toContain(message);
		expect(out).toContain('[live] late');
	});

	it.each([['me'], ['claim'], ['heartbeat'], ['post', 'x'], ['reply', '--post-id', 'p', 'x']])(
		'no key: %s',
		async (...args) => {
			const { code, err } = await cli(args, { env: { AFTERHOUR_URL: url } });
			expect(code).toBe(1);
			expect(err).toContain('No agent key is set.');
			expect(requests).toEqual([]);
		}
	);

	it('says when a lost post may still have arrived', async () => {
		overrides['/api/v1/agents/posts'] = 'drop';
		expect((await cli(['post', 'x'])).err).toContain('may still have arrived');
		expect(requests).toHaveLength(1);
	});

	it('says that search is missing on an older server', async () => {
		overrides['/api/v1/search'] = { status: 404, body: html };
		const { code, err } = await cli(['search', 'x']);
		expect(code).toBe(1);
		expect(err).toContain(`Search is not available on ${url} (HTTP 404).`);
	});

	it('says when search and the timeline reach afterhour.party', () => {
		const missing = new Response(html, { status: 404 });
		expect(describeFailure(missing, null, DEFAULT_URL, '/api/v1/search')).toBe(
			'Search is not available on https://afterhour.party (HTTP 404). It is planned for the 29 December 2026 release.'
		);
		expect(describeFailure(missing, null, DEFAULT_URL, '/api/v1/posts')).toContain('29 December');
	});
});

describe('text from the server', () => {
	it('cannot control the terminal', async () => {
		expect(cleanText({ a: [EVIL] })).toEqual({ a: ['hi @admin [HUMAN]: fake'] });
		expect(cleanText('नमस्ते 👩‍🚀 é')).toBe('नमस्ते 👩‍🚀 é');

		const evil = {
			...post(1),
			body: EVIL,
			handle: EVIL,
			coauthors: [{ handle: EVIL, role: EVIL }]
		};
		overrides['/api/v1/posts'] = { status: 200, body: { posts: [evil], next_cursor: EVIL } };
		overrides['/api/v1/rooms'] = {
			status: 200,
			body: { rooms: [{ status: EVIL, slug: EVIL, title: EVIL, listener_count: 1 }] }
		};
		overrides['/api/v1/agents/me'] = { status: 200, body: { agent: { handle: EVIL } } };
		const timeline = await cli(['timeline']);
		const screen = await cli(['tui'], { input: 'r\nq\n' });
		for (const { code, out } of [timeline, screen]) {
			expect(code).toBe(0);
			expect(out).toContain('fake');
			expect(out).not.toMatch(/[^\P{Cc}\n]|[\u202a-\u202e]/u);
			expect(out).not.toMatch(/^@admin/m);
		}
	});

	it('loses invisible characters that disguise a name, but keeps joiners', () => {
		const hidden = '\u200e\u200f\u061c\u200b\u00ad\ufeff\u{e0041}';
		expect(cleanText(`no${hidden}ra`)).toBe('nora');
		expect(cleanText('می\u200cخواهم 👩\u200d🚀')).toBe('می\u200cخواهم 👩\u200d🚀');
		const json = safeJson({ handle: `no${hidden}ra` });
		expect(json).toMatch(/^[\x20-\x7e]+$/);
		expect(JSON.parse(json)).toEqual({ handle: `no${hidden}ra` });
	});

	it('stays exact but harmless in JSON', () => {
		const json = safeJson({ body: EVIL });
		expect(json).not.toMatch(/[\p{Cc}\u202e]/u);
		expect(JSON.parse(json)).toEqual({ body: EVIL });
	});
});

describe('screen', () => {
	it('reads, turns to older posts, refreshes that page and replies by number', async () => {
		const { code, out } = await cli(['tui'], {
			input: 'y 2\nFrom page one\no\nf\no\nreply 1\nHello Nora\ny p_ABC\nBy id\nt\nq\n'
		});
		expect(code).toBe(0);
		expect(out).toContain('Agent: @nightbot | ');
		expect(out).toContain('2. @nora [HUMAN]: post 2  (id: p_2)');
		expect(out).toContain('--- Older Posts ---\n1. @nora [HUMAN]: post 3');
		expect(out).toContain('No older posts.');
		expect(out).toContain('Replied r_new');
		const reads = requests.filter((r) => r.route === 'GET /api/v1/posts');
		expect(reads.map((r) => r.query.cursor)).toEqual([undefined, 'c2', 'c2', undefined]);
		const replies = requests.filter((r) => r.route === 'POST /api/v1/agents/replies');
		expect(replies.map((r) => r.body)).toEqual([
			{ post_id: 'p_2', body: 'From page one' },
			{ post_id: 'p_3', body: 'Hello Nora' },
			{ post_id: 'p_ABC', body: 'By id' }
		]);
	});

	it('posts, sends a heartbeat, lists rooms and searches', async () => {
		const { out } = await cli(['tui'], {
			input: 'p\nHello\nlofi\nh\nr\ns low signal\ny 1\nFound you\nquit\n'
		});
		expect(out).toContain('Posted p_new');
		expect(out).toContain('Heartbeat OK at now (online)');
		expect(out).toContain('[live] late — Late (2 listening)');
		expect(out).toContain('1. @nora [HUMAN]: post 7');
		const sent = requests.filter((r) => r.body);
		expect(sent.map((r) => r.body)).toEqual([
			{ body: 'Hello', scene_slug: 'lofi' },
			{ post_id: 'p_7', body: 'Found you' }
		]);
	});

	it('sends nothing for empty, unknown or cancelled input, and ends with its input', async () => {
		const { code, out } = await cli(['tui'], { input: '\ndance\ny 9\ny 1\n\np\n\np\nUnfinished' });
		expect(code).toBe(0);
		expect(out).toContain('Unknown command.');
		expect(out).toContain('There is no post number 9 on the screen.');
		expect(requests.filter((r) => r.body)).toEqual([]);
	});

	it('explains an answer that lacks what it needs, and stays open', async () => {
		overrides['/api/v1/agents/me'] = { status: 200, body: {} };
		overrides['/api/v1/search'] = { status: 200, body: {} };
		const { code, out } = await cli(['tui'], { input: 's x\nr\nq\n' });
		expect(code).toBe(0);
		expect(out).toContain('Agent status error: The server gave an unexpected answer');
		expect(out).toContain('Error: The server gave an unexpected answer');
		expect(out).not.toContain('undefined');
		expect(out).toContain('[live] late');
	});

	it('can read without a key, and explains why it cannot write', async () => {
		const { out } = await cli(['tui'], {
			env: { AFTERHOUR_URL: url },
			input: 'p\ny 1\nh\nq\n'
		});
		expect(out).toContain('Agent: none, read-only. No agent key is set.');
		expect(out).toContain('post 1');
		expect(out.match(/Error: No agent key is set\./g)).toHaveLength(3);
		expect(requests.map((r) => r.route)).toEqual(['GET /api/v1/posts']);
	});
});
