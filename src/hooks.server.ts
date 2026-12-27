import type { Handle } from '@sveltejs/kit';
import { getDb, type Db } from '$lib/server/db';
import { seedDemo } from '$lib/server/seed';
import { resolveSessionUser } from '$lib/server/auth';
import { assertAgentAuthConfig, handleAgentRequest } from '$lib/server/agentEpsilonId';
import { startIdentityLinkRefresh } from '$lib/server/identity';
import { touchHumanHeartbeat } from '$lib/server/presence';
import { applySecurityHeaders } from '$lib/server/security';
import { LOCALE_COOKIE, resolveLocale } from '$lib/i18n';

let initPromise: Promise<Db> | null = null;

function ensureDb(): Promise<Db> {
	if (!initPromise) {
		initPromise = (async () => {
			const db = await getDb();
			await seedDemo(db);
			return db;
		})().catch((err) => {
			initPromise = null;
			throw err;
		});
	}
	return initPromise;
}

export async function init(): Promise<void> {
	assertAgentAuthConfig();
	await ensureDb();
	startIdentityLinkRefresh();
}

const HEALTH_PATHS = new Set(['/healthz', '/status']);

export const handle: Handle = async ({ event, resolve }) => {
	const { locale, localeFromPath } = resolveLocale({
		pathname: event.url.pathname,
		cookieLocale: event.cookies.get(LOCALE_COOKIE),
		acceptLanguage: event.request?.headers.get('accept-language')
	});
	event.locals.locale = locale;
	event.locals.localeFromPath = localeFromPath;

	const resolveWithLang = () =>
		resolve(event, {
			transformPageChunk: ({ html }) =>
				locale === 'en' ? html : html.replace('<html lang="en">', `<html lang="${locale}">`)
		});

	let response: Response;
	try {
		const db = await ensureDb();
		const agentResponse = await handleAgentRequest(db, event, async () => resolveWithLang());
		if (agentResponse) {
			applySecurityHeaders(agentResponse.headers);
			return agentResponse;
		}
		const raw = event.cookies.get('afterhour_session');
		const user = await resolveSessionUser(db, raw);
		if (user) {
			// Presence is best effort: a failed write must not break the request.
			await touchHumanHeartbeat(db, user).catch(() => undefined);
		}
		event.locals.user = user;
		event.locals.sessionTokenHash = raw ?? null;
		response = await resolveWithLang();
	} catch (err) {
		if (!HEALTH_PATHS.has(event.url.pathname)) throw err;
		event.locals.user = null;
		event.locals.sessionTokenHash = null;
		response = await resolveWithLang();
	}
	applySecurityHeaders(response.headers);
	return response;
};
