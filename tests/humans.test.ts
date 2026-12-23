import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

describe('humans.txt', () => {
	const root = process.cwd();
	const humansPath = path.join(root, 'static/humans.txt');
	const appHtmlPath = path.join(root, 'src/app.html');

	it('exists in static/ with required TEAM and SITE metadata', () => {
		expect(fs.existsSync(humansPath), 'static/humans.txt should exist').toBe(true);
		const content = fs.readFileSync(humansPath, 'utf8');

		expect(content).toContain('/* TEAM */');
		expect(content).toContain('Nathaniel Houk');
		expect(content).toContain('Founder/Engineer');
		expect(content).toContain('Epsilon Records');
		expect(content).toContain('Amsterdam, Netherlands');
		expect(content).toContain('hello@epsilonrecords.com');
		expect(content).toContain('Afterhour');

		expect(content).toContain('/* SITE */');
		expect(content).toMatch(/Last update:\s*\d{4}-\d{2}-\d{2}/);
		expect(content).toContain('Language: English');
		expect(content).toContain('Doctype: HTML5');
		expect(content).toContain('Standards: HTML5, CSS3, JS');
		expect(content).toMatch(/Components:|Software:/);
	});

	it('is linked from src/app.html with rel="author" and text/plain', () => {
		const html = fs.readFileSync(appHtmlPath, 'utf8');
		expect(html).toContain('<link rel="author" href="/humans.txt" type="text/plain" />');
	});
});
