import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { closeDb, getDb, type Db } from '../src/lib/server/db';
import { createHumanAccount } from '../src/lib/server/auth';
import { createTrackFromUpload, getTrack } from '../src/lib/server/music';
import { parseByteRange } from '../src/lib/server/storage';
import { GET, HEAD } from '../src/routes/media/[...key]/+server';

const SIZE = 300_000;
const content = new Uint8Array(SIZE).map((_, i) => i % 251);
let dir: string;
let db: Db;
let trackId: string;
let key: string;

function event(mediaKey: string, range?: string, method = 'GET'): any {
	const headers = range === undefined ? undefined : { range };
	return {
		params: { key: mediaKey },
		request: new Request(`http://localhost/media/${mediaKey}`, { method, headers })
	};
}
const get = async (mediaKey: string, range?: string) => GET(event(mediaKey, range));
const bytes = async (res: Response) => new Uint8Array(await res.arrayBuffer());

beforeAll(async () => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afterhour-media-'));
	process.env.AFTERHOUR_STORAGE_DIR = dir;
	process.env.DATABASE_URL = 'memory://afterhour-media-test';
	db = await getDb();
	const artist = await createHumanAccount(db, { handle: 'media-artist' });
	trackId = await createTrackFromUpload(db, artist.id, {
		title: 'Streamed',
		audio: { bytes: content, mimeType: 'audio/wav' }
	});
	key = (await getTrack(db, trackId))!.audio_key;
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
	delete process.env.AFTERHOUR_STORAGE_DIR;
	await closeDb();
	fs.rmSync(dir, { recursive: true, force: true });
});

describe('media ranges', () => {
	it('parses single ranges and rejects unusable ones', () => {
		const cases: [string | null, ReturnType<typeof parseByteRange>][] = [
			[null, null],
			['bytes=0-', { start: 0, end: 999 }],
			['bytes=0-0', { start: 0, end: 0 }],
			['bytes=999-', { start: 999, end: 999 }],
			['bytes=900-5000', { start: 900, end: 999 }],
			['bytes=-500', { start: 500, end: 999 }],
			['bytes=-5000', { start: 0, end: 999 }],
			['Bytes = 1-2', { start: 1, end: 2 }],
			['bytes=1000-', 'invalid'],
			['bytes=5-2', 'invalid'],
			['bytes=-0', 'invalid'],
			['bytes=-', 'invalid'],
			['bytes=', 'invalid'],
			['bytes=a-b', 'invalid'],
			['bytes=--5', 'invalid'],
			['bytes=1.5-3', 'invalid'],
			// Several ranges and other units fall back to the whole file, as HTTP allows.
			['bytes=0-1,5-6', null],
			['items=0-5', null]
		];
		for (const [header, expected] of cases) {
			expect(parseByteRange(header, 1000), String(header)).toEqual(expected);
		}
		expect(parseByteRange('bytes=0-', 0)).toBe('invalid');
	});

	it('serves exactly the requested bytes', async () => {
		for (const [range, start, end] of [
			['bytes=100-199', 100, 199],
			['bytes=-500', SIZE - 500, SIZE - 1],
			['bytes=299990-', 299_990, SIZE - 1],
			[`bytes=-${SIZE * 2}`, 0, SIZE - 1]
		] as const) {
			const res = await get(key, range);
			expect(res.status, range).toBe(206);
			expect(res.headers.get('content-range')).toBe(`bytes ${start}-${end}/${SIZE}`);
			expect(res.headers.get('content-length')).toBe(String(end - start + 1));
			expect(Buffer.compare(await bytes(res), content.subarray(start, end + 1))).toBe(0);
		}
		const full = await get(key);
		expect(full.status).toBe(200);
		expect(full.headers.get('content-length')).toBe(String(SIZE));
		expect(Buffer.compare(await bytes(full), content)).toBe(0);
	});

	it('answers 416 with the file size for unusable ranges', async () => {
		for (const range of [`bytes=${SIZE}-`, 'bytes=9-5', 'bytes=-0', 'bytes=-', 'bytes=x']) {
			const res = await get(key, range);
			expect(res.status, range).toBe(416);
			expect(res.headers.get('content-range')).toBe(`bytes */${SIZE}`);
		}
	});

	it('streams from disk instead of loading the file', async () => {
		const readFile = vi.spyOn(fs, 'readFileSync');
		const open = vi.spyOn(fs.promises, 'open');
		const res = await get(key, 'bytes=10-19');
		await bytes(res);
		expect(readFile).not.toHaveBeenCalled();
		const file = await open.mock.results[0].value;
		// The handle is closed once the body has been sent.
		await vi.waitFor(() => expect(file.fd).toBe(-1));
	});

	it('closes the file when the client goes away', async () => {
		const open = vi.spyOn(fs.promises, 'open');
		const res = await get(key);
		await res.body!.cancel();
		const file = await open.mock.results[0].value;
		await vi.waitFor(() => expect(file.fd).toBe(-1));
	});

	it('serves an empty file', async () => {
		const empty = `audio/${randomUUID()}.wav`;
		fs.writeFileSync(path.join(dir, empty), '');
		const res = await get(empty);
		expect([res.status, res.headers.get('content-length')]).toEqual([200, '0']);
		expect((await get(empty, 'bytes=0-')).status).toBe(416);
	});
});

describe('media access', () => {
	it('supports HEAD without opening the file', async () => {
		const open = vi.spyOn(fs.promises, 'open');
		const res = await HEAD(event(key, 'bytes=0-9', 'HEAD'));
		expect(res.status).toBe(200);
		expect(res.headers.get('content-length')).toBe(String(SIZE));
		expect(res.headers.get('accept-ranges')).toBe('bytes');
		expect(res.body).toBeNull();
		expect(open).not.toHaveBeenCalled();
		const missing = `audio/${randomUUID()}.wav`;
		expect((await HEAD(event(missing, undefined, 'HEAD'))).status).toBe(404);
	});

	it('never touches the disk for bad keys, hidden tracks or suspended artists', async () => {
		const disk = [
			vi.spyOn(fs, 'existsSync'),
			vi.spyOn(fs, 'readFileSync'),
			vi.spyOn(fs.promises, 'stat'),
			vi.spyOn(fs.promises, 'open')
		];
		const expectBlocked = async (mediaKey: string) => {
			for (const range of [undefined, 'bytes=0-1', 'bytes=x']) {
				expect((await get(mediaKey, range)).status).toBe(404);
			}
			expect((await HEAD(event(mediaKey, undefined, 'HEAD'))).status).toBe(404);
			for (const spy of disk) expect(spy).not.toHaveBeenCalled();
		};
		await expectBlocked('../package.json');
		await expectBlocked('audio/../../x.wav');

		const at = new Date().toISOString();
		await db.prepare('UPDATE tracks SET hidden_at = ? WHERE id = ?').run(at, trackId);
		await expectBlocked(key);
		await db.prepare('UPDATE tracks SET hidden_at = NULL WHERE id = ?').run(trackId);
		await db.prepare('UPDATE users SET suspended_at = ?').run(at);
		await expectBlocked(key);
		await db.prepare('UPDATE users SET suspended_at = NULL').run();
		expect((await get(key, 'bytes=0-0')).status).toBe(206);
	});
});
