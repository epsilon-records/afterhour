import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { apiError, apiErrorFrom, resolveActor } from '$lib/server/api';
import { getRoomRevision, getRoomState, subscribeRoomUpdates } from '$lib/server/rooms';

const KEEPALIVE_MS = 15_000;
const FALLBACK_POLL_MS = 5_000;

/**
 * Server-Sent Events stream for live listening room sync.
 * Sends an initial state snapshot, pushes immediately on in-process mutations,
 * and falls back to a lightweight DB revision poll for multi-instance Node deployments.
 */
export const GET: RequestHandler = async (event) => {
	try {
		const db = await getDb();
		const actor = await resolveActor(db, event);
		const slug = event.params.slug;
		const initial = await getRoomState(db, slug, actor?.id ?? null);
		if (!initial) return apiError('Room not found', 404);

		const encoder = new TextEncoder();
		let lastRevision = initial.playback.revision;
		let closed = false;

		let unsubscribe = () => {};
		let keepaliveTimer: ReturnType<typeof setInterval> | null = null;
		let pollTimer: ReturnType<typeof setInterval> | null = null;

		const cleanup = () => {
			if (closed) return;
			closed = true;
			unsubscribe();
			if (keepaliveTimer) clearInterval(keepaliveTimer);
			if (pollTimer) clearInterval(pollTimer);
		};

		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				const send = (chunk: string) => {
					if (closed) return;
					try {
						controller.enqueue(encoder.encode(chunk));
					} catch {
						cleanup();
					}
				};

				const pushState = async () => {
					if (closed) return;
					try {
						const state = await getRoomState(db, slug, actor?.id ?? null);
						if (!state) {
							cleanup();
							controller.close();
							return;
						}
						lastRevision = state.playback.revision;
						send(`event: state\ndata: ${JSON.stringify(state)}\n\n`);
					} catch {
						// Ignore transient poll errors; keep stream open for next tick.
					}
				};

				send(`event: state\ndata: ${JSON.stringify(initial)}\n\n`);

				unsubscribe = subscribeRoomUpdates(slug, () => {
					void pushState();
				});

				pollTimer = setInterval(() => {
					if (closed) return;
					void getRoomRevision(db, slug)
						.then((rev) => {
							if (rev && rev.revision !== lastRevision) {
								return pushState();
							}
						})
						.catch(() => undefined);
				}, FALLBACK_POLL_MS);

				keepaliveTimer = setInterval(() => {
					send(`: keepalive ${Date.now()}\n\n`);
				}, KEEPALIVE_MS);

				event.request.signal.addEventListener('abort', () => {
					cleanup();
					try {
						controller.close();
					} catch {
						// Already closed.
					}
				});
			},
			cancel() {
				cleanup();
			}
		});

		return new Response(stream, {
			headers: {
				'Content-Type': 'text/event-stream',
				'Cache-Control': 'no-cache, no-transform',
				Connection: 'keep-alive',
				'X-Accel-Buffering': 'no'
			}
		});
	} catch (err) {
		return apiErrorFrom(err);
	}
};
