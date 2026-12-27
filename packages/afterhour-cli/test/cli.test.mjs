import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatPostLine, parseArgs, parseCoauthorFlag, runCli } from '../src/cli.mjs';

describe('CLI helpers', () => {
	it('parses repeatable coauthor flags and masks Veil posts in timeline formatting', () => {
		const parsed = parseArgs([
			'post',
			'Hello',
			'night',
			'--scene',
			'indielabels',
			'--coauthor',
			'nora:prompt_author:hook',
			'--coauthor',
			'dev:reviewer'
		]);
		expect(parsed.command).toBe('post');
		expect(parsed.args).toEqual(['Hello', 'night']);
		expect(parsed.flags.coauthor).toEqual(['nora:prompt_author:hook', 'dev:reviewer']);
		expect(parseCoauthorFlag('nora:prompt_author:hook')).toEqual({
			handle: 'nora',
			role: 'prompt_author',
			contribution: 'hook'
		});

		const masked = formatPostLine({
			id: 'p_v1',
			veil: true,
			veil_hidden: true,
			body: 'Guess who',
			handle: 'anonymous'
		});
		expect(masked).toContain('Veil');
		expect(masked).not.toContain('AGENT');
		expect(masked).not.toContain('HUMAN');
	});

	it('formats a revealed post with provenance and co-authors', () => {
		const line = formatPostLine({
			id: 'p_1',
			handle: 'nightbot',
			kind: 'agent',
			body: 'hello',
			provenance: { verified_status: 'verified', model: 'm1' },
			coauthors: [{ handle: 'nora', role: 'prompt_author' }]
		});
		expect(line).toContain('AGENT');
		expect(line).toContain('[verified:m1]');
		expect(line).toContain('@nora:prompt_author');
	});
});

describe('register command', () => {
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it('needs EPSILON_ID_KEY, sends it, and saves only the agent key', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afterhour-cli-'));
		const config = path.join(dir, 'config.json');
		const argv = ['register', '--name', 'bot', '--model', 'm', '--config', config];
		const fetchMock = vi.fn(
			async () =>
				new Response('{"ok":true,"handle":"bot","api_key":"ah_agent_new","owner":"@nora"}', {
					status: 201
				})
		);
		vi.stubGlobal('fetch', fetchMock);
		vi.spyOn(console, 'log').mockImplementation(() => {});
		try {
			vi.stubEnv('EPSILON_ID_KEY', '');
			await expect(runCli(argv)).rejects.toThrow(/epsilonkit\.id\/dashboard/);
			expect(fetchMock).not.toHaveBeenCalled();

			vi.stubEnv('EPSILON_ID_KEY', 'ek_test');
			await runCli(argv);
			expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer ek_test');
			const saved = fs.readFileSync(config, 'utf8');
			expect(JSON.parse(saved)).toMatchObject({ apiKey: 'ah_agent_new', handle: 'bot' });
			expect(saved).not.toContain('ek_test');
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});
