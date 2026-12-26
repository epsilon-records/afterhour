import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const MACOS_FILENAME = /^Afterhour-macos-(\d+)\.(\d+)\.(\d+)\.zip$/;

/** Directory on the droplet's persistent disk containing release artifacts. */
export const DEFAULT_DOWNLOAD_DIR = '/app/data/downloads';

export function downloadDir(): string {
	return path.resolve(process.env.AFTERHOUR_DOWNLOAD_DIR || DEFAULT_DOWNLOAD_DIR);
}

/** Read an uploaded macOS zip, or return null when the name is not a release or it is missing. */
export function readMacosDownload(filename: string): Uint8Array | null {
	if (!MACOS_FILENAME.test(filename)) return null;
	try {
		const bytes = readFileSync(path.join(downloadDir(), filename));
		return bytes.byteLength > 0 ? new Uint8Array(bytes) : null;
	} catch {
		return null;
	}
}

export interface MacosDownload {
	version: string;
	filename: string;
	url: string;
	sha256: string;
}

/**
 * The newest uploaded macOS release, or null when there is none. The version comes from the file
 * name and the checksum from the file itself, so neither can disagree with what is served.
 */
export function latestMacosDownload(): MacosDownload | null {
	let names: string[];
	try {
		names = readdirSync(downloadDir());
	} catch {
		return null;
	}
	const releases = names
		.flatMap((filename) => {
			const match = MACOS_FILENAME.exec(filename);
			return match ? [{ filename, parts: match.slice(1).map(Number) }] : [];
		})
		.sort((a, b) => b.parts[0] - a.parts[0] || b.parts[1] - a.parts[1] || b.parts[2] - a.parts[2]);
	for (const { filename, parts } of releases) {
		const bytes = readMacosDownload(filename);
		if (!bytes) continue;
		return {
			version: parts.join('.'),
			filename,
			url: `/download/macos/${filename}`,
			sha256: createHash('sha256').update(bytes).digest('hex')
		};
	}
	return null;
}
