import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const MAX_AUDIO_BYTES = 15 * 1024 * 1024;
export const MAX_ARTWORK_BYTES = 5 * 1024 * 1024;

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

function safeKey(key: string): string {
	if (
		!/^(audio|artwork)\/[a-f0-9-]+\.(mp3|wav|ogg|webm|m4a|flac|aac|jpg|png|webp|gif)$/.test(key)
	) {
		throw new Error('Invalid media key');
	}
	return key;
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
	const full = path.join(storageRoot(), safeKey(key));
	fs.mkdirSync(path.dirname(full), { recursive: true });
	fs.writeFileSync(full, input.bytes);
	return { key, mime, bytes: input.bytes.byteLength };
}

export function readStoredObject(key: string): { bytes: Buffer; mime: string } | null {
	const clean = safeKey(key);
	const full = path.join(storageRoot(), clean);
	if (!fs.existsSync(full)) return null;
	const ext = path.extname(clean).slice(1);
	return { bytes: fs.readFileSync(full), mime: EXT_MIME[ext] ?? 'application/octet-stream' };
}

export function deleteStoredObject(key: string): void {
	const full = path.join(storageRoot(), safeKey(key));
	if (fs.existsSync(full)) fs.rmSync(full, { force: true });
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
