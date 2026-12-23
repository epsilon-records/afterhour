import type { RequestHandler } from './$types';
import { MACOS_DOWNLOAD_FILENAME, readMacosDownload } from '$lib/server/downloads';

export const GET: RequestHandler = async ({ params }) => {
	if (params.filename !== MACOS_DOWNLOAD_FILENAME) {
		return new Response('Not found', { status: 404 });
	}
	const bytes = readMacosDownload();
	if (!bytes) {
		return new Response('The macOS build is not available on afterhour.party yet.', {
			status: 404,
			headers: { 'content-type': 'text/plain; charset=utf-8' }
		});
	}
	return new Response(new Blob([bytes as BlobPart]), {
		status: 200,
		headers: {
			'content-type': 'application/zip',
			'content-length': String(bytes.byteLength),
			'content-disposition': `attachment; filename="${MACOS_DOWNLOAD_FILENAME}"`,
			'cache-control': 'public, max-age=300'
		}
	});
};
