import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';

export const MAX_AUDIO_BYTES = 15 * 1024 * 1024;
export const MAX_ARTWORK_BYTES = 5 * 1024 * 1024;

const DEFAULT_UPLOAD_QUOTA_MB = 500;

/** Total bytes one account may store. */
export function uploadQuotaBytes(): number {
	const configured = Number(process.env.AFTERHOUR_UPLOAD_QUOTA_MB?.trim() || NaN);
	const megabytes = configured > 0 ? configured : DEFAULT_UPLOAD_QUOTA_MB;
	return Math.floor(megabytes * 1024 * 1024);
}

export type UploadKind = 'audio' | 'artwork';

const AUDIO_TYPES: Record<string, string> = {
	'audio/mpeg': 'mp3',
	'audio/mp3': 'mp3',
	'audio/wav': 'wav',
	'audio/x-wav': 'wav',
	'audio/ogg': 'ogg',
	'audio/webm': 'webm',
	'audio/mp4': 'm4a',
	'audio/x-m4a': 'm4a',
	'audio/flac': 'flac',
	'audio/aac': 'aac'
};

const IMAGE_TYPES: Record<string, string> = {
	'image/jpeg': 'jpg',
	'image/png': 'png',
	'image/webp': 'webp',
	'image/gif': 'gif'
};

const EXT_MIME: Record<string, string> = {
	mp3: 'audio/mpeg',
	wav: 'audio/wav',
	ogg: 'audio/ogg',
	webm: 'audio/webm',
	m4a: 'audio/mp4',
	flac: 'audio/flac',
	aac: 'audio/aac',
	jpg: 'image/jpeg',
	png: 'image/png',
	webp: 'image/webp',
	gif: 'image/gif'
};

export function storageRoot(): string {
	const configured = process.env.AFTERHOUR_STORAGE_DIR;
	return configured ? path.resolve(configured) : path.join(process.cwd(), 'data', 'uploads');
}

export function validateUpload(
	kind: UploadKind,
	input: { mimeType: string; bytes: number }
): { mime: string; ext: string } {
	const allowed = kind === 'audio' ? AUDIO_TYPES : IMAGE_TYPES;
	const max = kind === 'audio' ? MAX_AUDIO_BYTES : MAX_ARTWORK_BYTES;
	const mime = input.mimeType.split(';')[0].trim().toLowerCase();
	const ext = allowed[mime];
	if (!ext) {
		throw new Error(
			kind === 'audio'
				? 'Unsupported audio type. Use MP3, WAV, OGG, WebM, M4A, FLAC or AAC.'
				: 'Unsupported artwork type. Use JPEG, PNG, WebP or GIF.'
		);
	}
	if (!Number.isFinite(input.bytes) || input.bytes <= 0) throw new Error('File is empty');
	if (input.bytes > max) {
		throw new Error(
			`${kind === 'audio' ? 'Audio' : 'Artwork'} must be ${Math.round(max / (1024 * 1024))} MB or smaller`
		);
	}
	return { mime, ext };
}

export function isValidMediaKey(key: string): boolean {
	return /^(audio|artwork)\/[a-f0-9-]+\.(mp3|wav|ogg|webm|m4a|flac|aac|jpg|png|webp|gif)$/.test(
		key
	);
}

function storedPath(key: string): string {
	if (!isValidMediaKey(key)) throw new Error('Invalid media key');
	return path.join(storageRoot(), key);
}

export function storeUpload(
	kind: UploadKind,
	input: { bytes: Uint8Array; mimeType: string }
): { key: string; mime: string; bytes: number } {
	const { mime, ext } = validateUpload(kind, {
		mimeType: input.mimeType,
		bytes: input.bytes.byteLength
	});
	const key = `${kind}/${randomUUID()}.${ext}`;
	const full = storedPath(key);
	fs.mkdirSync(path.dirname(full), { recursive: true });
	fs.writeFileSync(full, input.bytes);
	return { key, mime, bytes: input.bytes.byteLength };
}

/** Size and type of a stored file, without reading it. */
export async function statStoredObject(
	key: string
): Promise<{ size: number; mime: string } | null> {
	const full = storedPath(key);
	try {
		const stat = await fs.promises.stat(full);
		if (!stat.isFile()) return null;
		return {
			size: stat.size,
			mime: EXT_MIME[path.extname(key).slice(1)] ?? 'application/octet-stream'
		};
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
		throw err;
	}
}

/** Stream bytes `start` to `end` (both included). Nothing outside that range is read. */
export async function streamStoredObject(
	key: string,
	start: number,
	end: number
): Promise<ReadableStream<Uint8Array>> {
	const file = await fs.promises.open(storedPath(key), 'r');
	return Readable.toWeb(file.createReadStream({ start, end })) as ReadableStream<Uint8Array>;
}

export type ByteRange = { start: number; end: number };

/**
 * Parse a Range header for a file of `size` bytes. Returns null when the whole file should be sent
 * (no header, another unit, or several ranges, which are not supported) and 'invalid' for a 416.
 */
export function parseByteRange(header: string | null, size: number): ByteRange | 'invalid' | null {
	const spec = /^\s*bytes\s*=(.*)$/i.exec(header ?? '')?.[1];
	if (spec === undefined) return null;
	if (/^\s*\d*-\d*\s*(,\s*\d*-\d*\s*)+$/.test(spec)) return null;
	const match = /^\s*(\d*)-(\d*)\s*$/.exec(spec);
	if (!match || (!match[1] && !match[2])) return 'invalid';
	const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
	const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
	return start <= end ? { start, end } : 'invalid';
}

export function deleteStoredObject(key: string): void {
	fs.rmSync(storedPath(key), { force: true });
}

/** Generate a stable, deterministic waveform (0-100 bars) from raw audio bytes. */
export function buildWaveform(bytes: Uint8Array, bars = 64): number[] {
	if (bytes.length === 0) return Array(bars).fill(18);
	const out: number[] = [];
	const perBar = Math.max(1, Math.floor(bytes.length / bars));
	const stride = Math.max(1, Math.floor(perBar / 32));
	for (let i = 0; i < bars; i++) {
		const start = i * perBar;
		const end = i === bars - 1 ? bytes.length : Math.min(bytes.length, start + perBar);
		let sum = 0;
		let peak = 0;
		let n = 0;
		for (let j = start; j < end; j += stride) {
			const centered = Math.abs(bytes[j] - 128);
			sum += centered;
			if (centered > peak) peak = centered;
			n++;
		}
		const avg = n ? sum / n : 0;
		const value = Math.round(Math.max(10, Math.min(100, (peak * 0.55 + avg * 0.45) * 1.45)));
		out.push(value);
	}
	return out;
}
