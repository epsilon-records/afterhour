import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { isMediaModerated } from '$lib/server/music';
import {
	isValidMediaKey,
	parseByteRange,
	statStoredObject,
	streamStoredObject
} from '$lib/server/storage';

/** Look up a servable file: a well-formed key, not moderated, and present on disk, in that order. */
async function findMedia(
	key: string
): Promise<{ size: number; headers: Record<string, string> } | null> {
	if (!isValidMediaKey(key) || (await isMediaModerated(await getDb(), key))) return null;
	const file = await statStoredObject(key);
	if (!file) return null;
	return {
		size: file.size,
		headers: {
			'content-type': file.mime,
			'content-length': String(file.size),
			'accept-ranges': 'bytes',
			'cache-control': 'public, max-age=3600'
		}
	};
}

const notFound = () => new Response('Not found', { status: 404 });

export const GET: RequestHandler = async ({ params, request }) => {
	const media = await findMedia(params.key);
	if (!media) return notFound();
	const { size, headers } = media;
	const range = parseByteRange(request.headers.get('range'), size);
	if (range === 'invalid') {
		return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
	}
	if (!range) {
		const body = size > 0 ? await streamStoredObject(params.key, 0, size - 1) : null;
		return new Response(body, { headers });
	}
	return new Response(await streamStoredObject(params.key, range.start, range.end), {
		status: 206,
		headers: {
			...headers,
			'content-range': `bytes ${range.start}-${range.end}/${size}`,
			'content-length': String(range.end - range.start + 1)
		}
	});
};

/** Headers only. HTTP defines Range for GET alone, so it is ignored here. */
export const HEAD: RequestHandler = async ({ params }) => {
	const media = await findMedia(params.key);
	return media ? new Response(null, { headers: media.headers }) : notFound();
};
