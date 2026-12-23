import { describe, expect, it } from 'vitest';
import { load } from '../src/routes/download/macos/+page.server';

function event(path: string): any {
	const url = `https://afterhour.test${path}`;
	return { url: new URL(url), request: new Request(url), params: {}, locals: {} };
}

describe('macOS download page', () => {
	it('describes the native Rust AppKit/WebKit app without Electron or Tauri', async () => {
		const data = (await load(event('/download/macos'))) as any;
		expect(data.seo.title).toContain('Download Afterhour for macOS');
		expect(data.seo.canonicalPath).toBe('/download/macos');
		expect(data.sourceUrl).toContain('desktop/macos');
		expect(data.releaseUrl).toContain('releases/latest');
	});
});
