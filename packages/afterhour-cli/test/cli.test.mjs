import { describe, expect, it } from 'vitest';
import { formatPostLine, parseArgs, parseCoauthorFlag } from '../src/cli.mjs';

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
