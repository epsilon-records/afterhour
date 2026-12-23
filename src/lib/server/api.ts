import { json } from '@sveltejs/kit';

export function apiError(message: string, status = 400): Response {
	return json({ ok: false, error: message }, { status });
}

export async function parseJsonBody(request: Request): Promise<Record<string, unknown>> {
	const contentType = request.headers.get('content-type') ?? '';
	if (!contentType.includes('application/json')) {
		throw new Error('Content-Type must be application/json');
	}
	let parsed: unknown;
	try {
		parsed = await request.json();
	} catch {
		throw new Error('Invalid JSON body');
	}
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new Error('JSON body must be an object');
	}
	return parsed as Record<string, unknown>;
}
