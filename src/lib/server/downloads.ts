import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

export const MACOS_APP_VERSION = '0.1.0';
export const MACOS_DOWNLOAD_FILENAME = `Afterhour-macos-${MACOS_APP_VERSION}.zip`;
export const MACOS_DOWNLOAD_URL = `/download/macos/${MACOS_DOWNLOAD_FILENAME}`;

/** Directory on the droplet's persistent disk containing release artifacts. */
export const DEFAULT_DOWNLOAD_DIR = '/app/data/downloads';

export function downloadDir(): string {
	return path.resolve(process.env.AFTERHOUR_DOWNLOAD_DIR || DEFAULT_DOWNLOAD_DIR);
}

export function macosArtifactPath(): string {
	return path.join(downloadDir(), MACOS_DOWNLOAD_FILENAME);
}

/** Whether the macOS zip has been uploaded to the server. */
export function isMacosDownloadAvailable(): boolean {
	try {
		const artifact = macosArtifactPath();
		return existsSync(artifact) && statSync(artifact).isFile() && statSync(artifact).size > 0;
	} catch {
		return false;
	}
}

/** Read the uploaded macOS zip, or return null when it is not present. */
export function readMacosDownload(): Uint8Array | null {
	try {
		const artifact = macosArtifactPath();
		if (!existsSync(artifact)) return null;
		const stat = statSync(artifact);
		if (!stat.isFile() || stat.size === 0) return null;
		return new Uint8Array(readFileSync(artifact));
	} catch {
		return null;
	}
}
