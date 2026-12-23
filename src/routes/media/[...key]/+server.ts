import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { isMediaModerated } from '$lib/server/music';
import { readStoredObject } from '$lib/server/storage';

export const GET: RequestHandler = async ({ params, request }) => {
	let obj;
	try {
		obj = readStoredObject(params.key);
	} catch {
		return new Response('Not found', { status: 404 });
	}
	if (!obj || (await isMediaModerated(await getDb(), params.key))) {
		return new Response('Not found', { status: 404 });
	}
	const total = obj.bytes.byteLength;
	const range = request.headers.get('range');
	const headers: Record<string, string> = {
		'content-type': obj.mime,
		'accept-ranges': 'bytes',
		'cache-control': 'public, max-age=3600'
	};
	if (range) {
		const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
		if (match) {
			const unsatisfiable = () =>
				new Response(null, {
					status: 416,
					headers: { 'content-range': `bytes */${total}` }
				});
			if (!match[1] && !match[2]) return unsatisfiable();
			let start: number;
			let end: number;
			if (!match[1]) {
				// Suffix range ("bytes=-500"): the final N bytes, not the first N+1.
				const suffixLength = Number(match[2]);
				if (!Number.isFinite(suffixLength) || suffixLength <= 0 || total === 0) {
					return unsatisfiable();
				}
				start = Math.max(0, total - suffixLength);
				end = total - 1;
			} else {
				start = Number(match[1]);
				end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
			}
			if (Number.isFinite(start) && start >= 0 && start <= end && start < total) {
				const slice = obj.bytes.subarray(start, end + 1);
				return new Response(new Uint8Array(slice), {
					status: 206,
					headers: {
						...headers,
						'content-range': `bytes ${start}-${end}/${total}`,
						'content-length': String(slice.byteLength)
					}
				});
			}
			return unsatisfiable();
		}
	}
	return new Response(new Uint8Array(obj.bytes), {
		status: 200,
		headers: { ...headers, 'content-length': String(total) }
	});
};
