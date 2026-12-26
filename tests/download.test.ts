import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { load } from '../src/routes/download/macos/+page.server';
import { GET as downloadGet } from '../src/routes/download/macos/[filename]/+server';
import Page from '../src/routes/download/macos/+page.svelte';
import { render } from 'svelte/server';

const MACOS_DOWNLOAD_FILENAME = 'Afterhour-macos-0.1.0.zip';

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
		expect(data.download).toBeNull();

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
			expect(data.download.version).toBe('0.1.0');
			expect(data.download.url).toBe(`/download/macos/${MACOS_DOWNLOAD_FILENAME}`);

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

	it('takes the version and checksum from the newest file it serves', async () => {
		const dir = mkdtempSync(path.join(tmpdir(), 'afterhour-downloads-'));
		try {
			process.env.AFTERHOUR_DOWNLOAD_DIR = dir;
			writeFileSync(path.join(dir, 'Afterhour-macos-0.9.0.zip'), 'old');
			writeFileSync(path.join(dir, 'Afterhour-macos-0.10.0.zip'), 'first upload');
			writeFileSync(path.join(dir, 'Afterhour-macos-0.11.0.zip'), '');
			mkdirSync(path.join(dir, 'Afterhour-macos-0.12.0.zip'));
			writeFileSync(path.join(dir, 'Afterhour-macos-1.0.0-beta.zip'), 'not a release');
			const sha256 = async () => {
				const { download } = (await load(event('/download/macos'))) as any;
				expect(download.version).toBe('0.10.0');
				const response = await downloadGet({
					...event(download.url),
					params: { filename: download.filename }
				} as any);
				const served = Buffer.from(await response.arrayBuffer());
				expect(download.sha256).toBe(createHash('sha256').update(served).digest('hex'));
				return download.sha256;
			};
			const before = await sha256();
			writeFileSync(path.join(dir, 'Afterhour-macos-0.10.0.zip'), 'replacement');
			expect(await sha256()).not.toBe(before);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('streams two large downloads at once while the page still answers', async () => {
		const dir = mkdtempSync(path.join(tmpdir(), 'afterhour-downloads-'));
		try {
			process.env.AFTERHOUR_DOWNLOAD_DIR = dir;
			const zip = Buffer.alloc(32 * 1024 * 1024, 'afterhour');
			writeFileSync(path.join(dir, MACOS_DOWNLOAD_FILENAME), zip);
			const expected = createHash('sha256').update(zip).digest('hex');
			const readers = await Promise.all(
				[1, 2].map(async () => {
					const response = await downloadGet({
						...event(`/download/macos/${MACOS_DOWNLOAD_FILENAME}`),
						params: { filename: MACOS_DOWNLOAD_FILENAME }
					} as any);
					expect(response.headers.get('content-length')).toBe(String(zip.byteLength));
					return response.body!.getReader();
				})
			);
			const first = await Promise.all(readers.map((reader) => reader.read()));
			// Both downloads have started, and neither holds more than a small part of the file.
			for (const { value } of first) expect(value!.byteLength).toBeLessThan(1024 * 1024);
			const { download } = (await load(event('/download/macos'))) as any;
			expect(download.sha256).toBe(expected);

			const finish = async (reader: (typeof readers)[number], start: Uint8Array) => {
				const hash = createHash('sha256').update(start);
				for (let next = await reader.read(); !next.done; next = await reader.read())
					hash.update(next.value);
				return hash.digest('hex');
			};
			expect(await Promise.all(readers.map((r, i) => finish(r, first[i].value!)))).toEqual([
				expected,
				expected
			]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('computes the checksum once per version until the file is replaced', async () => {
		const dir = mkdtempSync(path.join(tmpdir(), 'afterhour-downloads-'));
		try {
			process.env.AFTERHOUR_DOWNLOAD_DIR = dir;
			const file = path.join(dir, MACOS_DOWNLOAD_FILENAME);
			const sha256 = async () => ((await load(event('/download/macos'))) as any).download.sha256;
			writeFileSync(file, 'aaaa');
			utimesSync(file, 1000, 1000);
			const before = await sha256();
			// Same size, time and file: a second read would notice the new bytes, the cache does not.
			writeFileSync(file, 'bbbb');
			utimesSync(file, 1000, 1000);
			expect(statSync(file).size).toBe(4);
			expect(await sha256()).toBe(before);
			utimesSync(file, 2000, 2000);
			expect(await sha256()).toBe(createHash('sha256').update('bbbb').digest('hex'));
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('says what the app needs, that it is unsigned, and shows the checksum', () => {
		const sha256 = 'ab'.repeat(32);
		const { body } = render(Page as any, {
			props: {
				data: {
					download: {
						version: '0.1.0',
						filename: MACOS_DOWNLOAD_FILENAME,
						url: `/download/macos/${MACOS_DOWNLOAD_FILENAME}`,
						sha256
					},
					sourceUrl: 'https://example.com'
				}
			}
		});
		for (const text of [
			'Apple Silicon',
			'macOS 12 or newer',
			'The app is unsigned.',
			'not notarised yet',
			'Open Anyway',
			sha256
		]) {
			expect(body).toContain(text);
		}
	});

	it('rejects other artifact filenames', async () => {
		for (const filename of ['other.zip', '../Afterhour-macos-0.1.0.zip']) {
			const response = await downloadGet({
				...event('/download/macos/other.zip'),
				params: { filename }
			} as any);
			expect(response.status).toBe(404);
		}
	});
});
