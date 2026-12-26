import { createHash } from 'node:crypto';
import { open, readdir, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';

const MACOS_FILENAME = /^Afterhour-macos-(\d+)\.(\d+)\.(\d+)\.zip$/;

/** Directory on the droplet's persistent disk containing release artifacts. */
export const DEFAULT_DOWNLOAD_DIR = '/app/data/downloads';

export function downloadDir(): string {
	return path.resolve(process.env.AFTERHOUR_DOWNLOAD_DIR || DEFAULT_DOWNLOAD_DIR);
}

/** Open an uploaded macOS zip, or return null when the name is not a release or it is missing. */
async function openRelease(filename: string) {
	if (!MACOS_FILENAME.test(filename)) return null;
	let file: FileHandle | undefined;
	try {
		file = await open(path.join(downloadDir(), filename));
		const stats = await file.stat();
		if (stats.isFile() && stats.size > 0) return { file, stats };
	} catch {
		// Missing or unreadable: the same as not uploaded.
	}
	await file?.close();
	return null;
}

/** Size of an uploaded macOS zip, without reading it. */
export async function macosDownloadSize(filename: string): Promise<number | null> {
	const release = await openRelease(filename);
	await release?.file.close();
	return release?.stats.size ?? null;
}

/** Stream an uploaded macOS zip in small pieces, so large or slow downloads stay out of memory. */
export async function streamMacosDownload(
	filename: string
): Promise<{ size: number; body: ReadableStream<Uint8Array> } | null> {
	const release = await openRelease(filename);
	if (!release) return null;
	const { size } = release.stats;
	// Stop at the announced size. The stream closes the file when it ends or is cancelled.
	const stream = release.file.createReadStream({ end: size - 1 });
	return { size, body: Readable.toWeb(stream) as ReadableStream<Uint8Array> };
}

const checksums = new Map<string, { key: string; sha256: Promise<string | null> }>();

/** Checksum of a release, computed once per version unless its file is replaced. */
async function releaseChecksum(filename: string): Promise<string | null> {
	const release = await openRelease(filename);
	if (!release) return null;
	const { file, stats } = release;
	const key = `${downloadDir()}:${stats.ino}:${stats.size}:${stats.mtimeMs}`;
	const cached = checksums.get(filename);
	if (cached?.key === key) {
		await file.close();
		return cached.sha256;
	}
	const sha256 = (async () => {
		try {
			const hash = createHash('sha256');
			for await (const chunk of file.createReadStream()) hash.update(chunk);
			return hash.digest('hex');
		} catch {
			// Everyone waiting gets null, and the next visitor tries again.
			if (checksums.get(filename)?.key === key) checksums.delete(filename);
			return null;
		}
	})();
	checksums.set(filename, { key, sha256 });
	return sha256;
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
export async function latestMacosDownload(): Promise<MacosDownload | null> {
	let names: string[];
	try {
		names = await readdir(downloadDir());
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
		const sha256 = await releaseChecksum(filename);
		if (!sha256) continue;
		return {
			version: parts.join('.'),
			filename,
			url: `/download/macos/${filename}`,
			sha256
		};
	}
	return null;
}
