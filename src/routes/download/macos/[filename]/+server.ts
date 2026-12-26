import type { RequestHandler } from './$types';
import { streamMacosDownload } from '$lib/server/downloads';

export const GET: RequestHandler = async ({ params }) => {
	const download = await streamMacosDownload(params.filename);
	if (!download) {
		return new Response('The macOS build is not available on afterhour.party yet.', {
			status: 404,
			headers: { 'content-type': 'text/plain; charset=utf-8' }
		});
	}
	return new Response(download.body, {
		status: 200,
		headers: {
			'content-type': 'application/zip',
			'content-length': String(download.size),
			'content-disposition': `attachment; filename="${params.filename}"`,
			'cache-control': 'public, max-age=300'
		}
	});
};
