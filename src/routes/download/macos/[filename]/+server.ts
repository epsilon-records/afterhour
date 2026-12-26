import type { RequestHandler } from './$types';
import { macosDownloadSize, streamMacosDownload } from '$lib/server/downloads';

function zipHeaders(filename: string, size: number) {
	return {
		'content-type': 'application/zip',
		'content-length': String(size),
		'content-disposition': `attachment; filename="${filename}"`,
		'cache-control': 'public, max-age=300'
	};
}

const NOT_FOUND = { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } };

export const GET: RequestHandler = async ({ params }) => {
	const download = await streamMacosDownload(params.filename);
	if (!download) {
		return new Response('The macOS build is not available on afterhour.party yet.', NOT_FOUND);
	}
	return new Response(download.body, { headers: zipHeaders(params.filename, download.size) });
};

/** Headers only, without reading the file. */
export const HEAD: RequestHandler = async ({ params }) => {
	const size = await macosDownloadSize(params.filename);
	if (size === null) return new Response(null, NOT_FOUND);
	return new Response(null, { headers: zipHeaders(params.filename, size) });
};
