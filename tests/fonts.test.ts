import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

describe('self-hosted fonts', () => {
	const root = process.cwd();
	const html = fs.readFileSync(path.join(root, 'src/app.html'), 'utf8');
	const css = fs.readFileSync(path.join(root, 'src/app.css'), 'utf8');

	it('removes all Google Fonts references and preloads local Inter latin files', () => {
		expect(html).not.toMatch(/fonts\.googleapis\.com|fonts\.gstatic\.com/);
		expect(css).not.toMatch(/fonts\.googleapis\.com|fonts\.gstatic\.com/);
		expect(html).toContain('/fonts/inter-400-latin.woff2');
		expect(html).toContain('as="font"');
		expect(html).toContain('crossorigin');
	});

	it('declares @font-face rules with swap and unicode ranges for every used weight', () => {
		expect(css).toContain("font-family: 'Inter'");
		expect(css).toContain("font-family: 'DM Mono'");
		expect(css).toContain('font-display: swap');
		expect(css).toContain('unicode-range:');
		for (const weight of [400, 500, 600, 700, 800, 900]) {
			expect(css).toContain(`font-weight: ${weight};`);
		}
		expect(css).toMatch(/font-weight:\s*400;[\s\S]*?font-family:\s*'DM Mono'/);
	});

	it('ships local woff2 assets and OFL license files referenced by the CSS', () => {
		const urls = [...css.matchAll(/url\('(\/fonts\/[^']+\.woff2)'\)/g)].map((m) => m[1]);
		expect(urls.length).toBeGreaterThanOrEqual(46);
		for (const url of new Set(urls)) {
			const file = path.join(root, 'static', url);
			expect(fs.existsSync(file), `${file} should exist`).toBe(true);
			expect(fs.statSync(file).size).toBeGreaterThan(1000);
		}
		for (const license of ['OFL-Inter.txt', 'OFL-DMMono.txt']) {
			const file = path.join(root, 'static/fonts', license);
			expect(fs.existsSync(file), `${license} should exist`).toBe(true);
			expect(fs.readFileSync(file, 'utf8')).toContain('SIL Open Font License');
		}
	});
});
