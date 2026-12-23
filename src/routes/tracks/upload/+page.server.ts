import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { createTrackFromUpload } from '$lib/server/music';
import { MAX_ARTWORK_BYTES, MAX_AUDIO_BYTES } from '$lib/server/storage';
import { errorStatus } from '$lib/server/errors';
import { enforceRateLimit, userKey } from '$lib/server/rateLimit';
import { pageSeo } from '$lib/seo';

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user) throw redirect(303, '/login?next=/tracks/upload');
	return {
		seo: pageSeo({
			title: 'Upload a track',
			description: 'Upload audio and artwork to share a track on Afterhour.',
			path: '/tracks/upload',
			noindex: true
		}),
		user: locals.user
	};
};

function asFile(value: FormDataEntryValue | null): File | null {
	if (!value || typeof value === 'string') return null;
	return value;
}

export const actions: Actions = {
	default: async ({ request, locals }) => {
		if (!locals.user) throw redirect(303, '/login?next=/tracks/upload');
		try {
			// Counted before the body is read, so a refused upload costs no memory.
			enforceRateLimit('upload', userKey(locals.user.id));
		} catch (err) {
			return fail(errorStatus(err), { error: (err as Error).message });
		}
		const form = await request.formData();
		const audio = asFile(form.get('audio'));
		const artwork = asFile(form.get('artwork'));
		if (!audio || !audio.name) return fail(400, { error: 'Choose an audio file to upload' });
		if (audio.size > MAX_AUDIO_BYTES) {
			return fail(400, { error: 'Audio must be 15 MB or smaller' });
		}
		if (artwork && artwork.size > MAX_ARTWORK_BYTES) {
			return fail(400, { error: 'Artwork must be 5 MB or smaller' });
		}
		try {
			const trackId = await createTrackFromUpload(await getDb(), locals.user.id, {
				title: form.get('title'),
				description: form.get('description'),
				tags: form.get('tags'),
				durationSeconds: form.get('durationSeconds'),
				audio: { bytes: new Uint8Array(await audio.arrayBuffer()), mimeType: audio.type },
				artwork:
					artwork && artwork.size > 0
						? { bytes: new Uint8Array(await artwork.arrayBuffer()), mimeType: artwork.type }
						: null
			});
			throw redirect(303, `/tracks/${trackId}`);
		} catch (err) {
			if (err instanceof Error && 'status' in err && 'location' in err) throw err;
			return fail(errorStatus(err), { error: (err as Error).message });
		}
	}
};
