import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { load } from '../src/routes/download/macos/+page.server';
import { GET as downloadGet } from '../src/routes/download/macos/[filename]/+server';
import { MACOS_DOWNLOAD_FILENAME } from '../src/lib/server/downloads';

function event(pathname: string): any {
	const url = `https://afterhour.test${pathname}`;
	return { url: new URL(url), request: new Request(url), params: {}, locals: {} };
}

const originalDir = process.env.AFTERHOUR_DOWNLOAD_DIR;

afterEach(() => {
	if (originalDir === undefined) delete process.env.AFTERHOUR_DOWNLOAD_DIR;
	else process.env.AFTERHOUR_DOWNLOAD_DIR = originalDir;
});

describe('macOS download page', () => {
	it('describes the native Rust AppKit/WebKit app and shows unavailable until uploaded', async () => {
		process.env.AFTERHOUR_DOWNLOAD_DIR = path.join(tmpdir(), 'afterhour-missing-downloads');
		const data = (await load(event('/download/macos'))) as any;
		expect(data.seo.title).toContain('Download Afterhour for macOS');
		expect(data.seo.canonicalPath).toBe('/download/macos');
		expect(data.sourceUrl).toContain('desktop/macos');
		expect(data.available).toBe(false);
		expect(data.downloadUrl).toBeNull();
		expect(data.filename).toBe(MACOS_DOWNLOAD_FILENAME);

		const response = await downloadGet({
			...event(`/download/macos/${MACOS_DOWNLOAD_FILENAME}`),
			params: { filename: MACOS_DOWNLOAD_FILENAME }
		} as any);
		expect(response.status).toBe(404);
	});

	it('serves the zip directly from afterhour.party once uploaded', async () => {
		const dir = mkdtempSync(path.join(tmpdir(), 'afterhour-downloads-'));
		try {
			process.env.AFTERHOUR_DOWNLOAD_DIR = dir;
			writeFileSync(path.join(dir, MACOS_DOWNLOAD_FILENAME), 'zip-bytes');
			const data = (await load(event('/download/macos'))) as any;
			expect(data.available).toBe(true);
			expect(data.downloadUrl).toBe(`/download/macos/${MACOS_DOWNLOAD_FILENAME}`);

			const response = await downloadGet({
				...event(`/download/macos/${MACOS_DOWNLOAD_FILENAME}`),
				params: { filename: MACOS_DOWNLOAD_FILENAME }
			} as any);
			expect(response.status).toBe(200);
			expect(response.headers.get('content-type')).toBe('application/zip');
			expect(response.headers.get('content-disposition')).toContain(MACOS_DOWNLOAD_FILENAME);
			expect(await response.text()).toBe('zip-bytes');
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('rejects other artifact filenames', async () => {
		const response = await downloadGet({
			...event('/download/macos/other.zip'),
			params: { filename: 'other.zip' }
		} as any);
		expect(response.status).toBe(404);
	});
});
