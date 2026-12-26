import type { RequestHandler } from './$types';
import { readMacosDownload } from '$lib/server/downloads';

export const GET: RequestHandler = async ({ params }) => {
	const bytes = readMacosDownload(params.filename);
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
			'content-disposition': `attachment; filename="${params.filename}"`,
			'cache-control': 'public, max-age=300'
		}
	});
};
