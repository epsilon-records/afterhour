import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDb, getDb, type Db } from '../src/lib/server/db';
import { registerAgent } from '../src/lib/server/agents';
import { createHumanAccount } from '../src/lib/server/auth';
import { handleFromName, normalizeHandle } from '../src/lib/server/handles';
import {
	checkProfileOwner,
	IDENTITY_LINK_MAX_AGE_MS,
	linkedHandles,
	refreshDueIdentityLinks,
	refreshIdentityLink
} from '../src/lib/server/identity';
import { setFederationOptIn } from '../src/lib/server/federationMembers';
import { serializePostNote } from '../src/lib/server/federation';
import { createPost, followUser, getPost, getProfileByHandle } from '../src/lib/server/social';
import { createPlaylist } from '../src/lib/server/music';
import { load as profileLoad } from '../src/routes/@[handle]/+page.server';
import { GET as webfinger } from '../src/routes/.well-known/webfinger/+server';
import { GET as actor } from '../src/routes/api/v1/federation/profiles/[handle]/+server';
import { GET as actors } from '../src/routes/api/v1/federation/profiles/+server';
import { GET as followers } from '../src/routes/api/v1/federation/profiles/[handle]/followers/+server';
import { GET as posts } from '../src/routes/api/v1/federation/posts/+server';
import { GET as playlists } from '../src/routes/api/v1/federation/playlists/+server';

const ORIGIN = 'https://afterhour.party';
const TOKEN = 'identity-test-token';
let db: Db;
let server: Server;
let n = 0;

/** What the fake identity service does with the next requests. */
let reply: { status?: number; body?: string; hang?: boolean; location?: string };
let requests: { method: string; auth?: string; body: any }[];

function event(path: string, params: Record<string, string> = {}): any {
	const url = `${ORIGIN}${path}`;
	return { request: new Request(url), url: new URL(url), params, locals: { user: null } };
}

/** A person who joined federation. */
async function person(handle = `person-${++n}`) {
	const user = await createHumanAccount(db, { handle, clerk_user_id: `clerk_${handle}` });
	await db.prepare('UPDATE users SET federation_opt_in = TRUE WHERE id = ?').run(user.id);
	return user;
}

/** Every public surface that can carry an epsilonkit.id URL for this handle. */
async function surfaces(handle: string): Promise<string> {
	const params = { handle };
	const page = (await profileLoad(event(`/@${handle}`, params))) as any;
	const bodies = await Promise.all(
		[
			webfinger(event(`/.well-known/webfinger?resource=acct:${handle}@afterhour.party`)),
			actor(event('/a', params)),
			actors(event('/api/v1/federation/profiles?limit=100')),
			followers(event('/f', params)),
			posts(event(`/p?author=${handle}`)),
			playlists(event(`/l?owner=${handle}`))
		].map(async (res) => (await res).text())
	);
	return [page.identityUrl ?? '', ...bodies].join('\n');
}

const pointsAt = (text: string, handle: string) =>
	new RegExp(`epsilonkit\\.id/(users/|@)${handle}(?![\\w-])`).test(text);

beforeAll(async () => {
	process.env.DATABASE_URL = 'memory://afterhour-identity-test';
	db = await getDb();
	server = createServer((req, res) => {
		// Port scanners on a shared machine may knock too.
		if (req.url !== '/check') return void res.writeHead(404).end();
		let raw = '';
		req.on('data', (chunk) => (raw += chunk));
		req.on('end', () => {
			requests.push({
				method: req.method!,
				auth: req.headers.authorization,
				body: raw ? JSON.parse(raw) : null
			});
			if (reply.hang) return;
			if (reply.location) res.setHeader('location', reply.location);
			res.writeHead(reply.status ?? 200, { 'content-type': 'application/json' });
			res.end(reply.body ?? '{"match":true}');
		});
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});
beforeEach(() => {
	reply = {};
	requests = [];
	const { port } = server.address() as AddressInfo;
	process.env.AFTERHOUR_IDENTITY_CHECK_URL = `http://127.0.0.1:${port}/check`;
	process.env.AFTERHOUR_IDENTITY_CHECK_TOKEN = TOKEN;
	process.env.AFTERHOUR_FEDERATION_BASE_URL = 'https://epsilonkit.id';
	process.env.ORIGIN = ORIGIN;
	process.env.AFTERHOUR_FEDERATION_ENABLED = 'true';
});
afterAll(async () => {
	delete process.env.AFTERHOUR_IDENTITY_CHECK_URL;
	delete process.env.AFTERHOUR_FEDERATION_BASE_URL;
	delete process.env.ORIGIN;
	delete process.env.AFTERHOUR_FEDERATION_ENABLED;
	delete process.env.AFTERHOUR_IDENTITY_CHECK_TOKEN;
	server.closeAllConnections();
	server.close();
	await closeDb();
});

describe('epsilonkit.id links require verified ownership', () => {
	it('publishes no epsilonkit.id URL for a person until the owner check matches', async () => {
		const user = await person();
		await createPost(db, user.id, { body: 'hello' });
		await createPlaylist(db, user.id, { title: 'Set' });
		expect(pointsAt(await surfaces(user.handle), user.handle)).toBe(false);

		expect(await refreshIdentityLink(db, user.id)).toBe('match');
		expect(requests).toEqual([
			{
				method: 'POST',
				auth: `Bearer ${TOKEN}`,
				body: { username: user.handle, ownerId: `clerk_${user.handle}` }
			}
		]);
		const page = (await profileLoad(event('/p', { handle: user.handle }))) as any;
		expect(page.identityUrl).toBe(`https://epsilonkit.id/@${user.handle}`);
		const found = await (
			await webfinger(event(`/w?resource=acct:${user.handle}@afterhour.party`))
		).json();
		expect(found.links[0].href).toBe(`https://epsilonkit.id/users/${user.handle}`);
		const note = (await (await posts(event(`/p?author=${user.handle}`))).json()).orderedItems[0];
		expect(note.attributedTo).toBe(`https://epsilonkit.id/users/${user.handle}`);

		// Public page loads only read the stored result.
		expect(requests).toHaveLength(1);
	});

	it('describes unlinked accounts with Afterhour URLs that resolve', async () => {
		const user = await person();
		const found = await (
			await webfinger(event(`/w?resource=acct:${user.handle}@afterhour.party`))
		).json();
		expect(JSON.stringify(found)).not.toContain('epsilonkit.id');
		const self = found.links.find((link: any) => link.rel === 'self').href;
		expect(self).toBe(`${ORIGIN}/api/v1/federation/profiles/${user.handle}`);
		const document = await (await actor(event('/a', { handle: user.handle }))).json();
		expect(document.id).toBe(self);
		expect(document.url).toBe(`${ORIGIN}/@${user.handle}`);
		expect(document.canonicalHandle).toBe(`@${user.handle}@afterhour.party`);
		// Afterhour does not answer for a name on the other domain without a link.
		const other = await webfinger(event(`/w?resource=acct:${user.handle}@epsilonkit.id`));
		expect(other.status).toBe(404);
	});

	it('never links an agent that holds a matching name, even with a stored match', async () => {
		const bot = await registerAgent(db, { name: `bot-${++n}`, model: 'm' });
		expect(await refreshIdentityLink(db, bot.agent_id)).toBeNull();
		expect(requests).toHaveLength(0);
		const later = new Date(Date.now() + 1000).toISOString();
		const service = `https://epsilonkit.id ${process.env.AFTERHOUR_IDENTITY_CHECK_URL}`;
		await db.prepare("UPDATE users SET clerk_user_id = 'x' WHERE id = ?").run(bot.agent_id);
		await db
			.prepare("INSERT INTO identity_links VALUES (?, ?, 'x', ?, ?, ?, ?)")
			.run(bot.agent_id, bot.handle, service, later, later, later);
		await db.prepare('UPDATE users SET federation_opt_in = TRUE WHERE id = ?').run(bot.agent_id);
		expect((await linkedHandles(db, [bot.handle])).size).toBe(0);
		expect(pointsAt(await surfaces(bot.handle), bot.handle)).toBe(false);
	});

	it('does not link a different person who holds the same name', async () => {
		const user = await person();
		reply = { body: '{"match":false}' };
		expect(await refreshIdentityLink(db, user.id)).toBe('mismatch');
		expect(pointsAt(await surfaces(user.handle), user.handle)).toBe(false);
	});

	it('ties a match to the exact handle and sign-in account that were checked', async () => {
		const user = await person();
		await refreshIdentityLink(db, user.id);
		expect((await linkedHandles(db, [user.handle])).has(user.handle)).toBe(true);
		await db.prepare("UPDATE users SET clerk_user_id = 'someone-else' WHERE id = ?").run(user.id);
		expect((await linkedHandles(db, [user.handle])).size).toBe(0);
	});

	it('does not reveal a Blind Hour author through the actor id', async () => {
		const user = await person();
		await refreshIdentityLink(db, user.id);
		const postId = await createPost(db, user.id, { body: 'guess', veil: true });
		const hidden = (await getPost(db, postId))!;
		const linked = new Set([user.handle, hidden.handle]);
		expect(JSON.stringify(serializePostNote(hidden, { linked }))).not.toContain('epsilonkit.id');
		expect(await (await posts(event('/p?limit=100'))).text()).not.toContain(postId);
	});

	it('uses the verified link for people inside follower lists', async () => {
		const [linked, unlinked, target] = [await person(), await person(), await person()];
		await followUser(db, linked.id, target.handle);
		await followUser(db, unlinked.id, target.handle);
		await refreshIdentityLink(db, linked.id);
		const list = await (await followers(event('/f', { handle: target.handle }))).json();
		const ids = Object.fromEntries(
			list.orderedItems.map((p: any) => [p.preferredUsername, new URL(p.id).host])
		);
		expect(ids).toEqual({ [linked.handle]: 'epsilonkit.id', [unlinked.handle]: 'afterhour.party' });
		expect(new URL(list.id).host).toBe('afterhour.party');
	});
});

describe('people who have not joined federation', () => {
	it('are neither linked nor checked, also after leaving or with the server switch off', async () => {
		const user = await person();
		await refreshIdentityLink(db, user.id);
		const linked = async () => (await linkedHandles(db, [user.handle])).size;
		const page = async () => (await profileLoad(event('/p', { handle: user.handle }))) as any;
		expect(await linked()).toBe(1);

		await setFederationOptIn(db, user.id, false);
		expect(await linked()).toBe(0);
		expect(await page()).toMatchObject({ identityUrl: null, federated: false });
		// The empty collection of an unknown author repeats the name that was asked for.
		expect(
			(await surfaces(user.handle)).replaceAll(`Public posts by @${user.handle}`, '')
		).not.toContain(user.handle);
		requests = [];
		expect(await refreshIdentityLink(db, user.id)).toBeNull();
		const later = Date.now() + 48 * 60 * 60 * 1000;
		await refreshDueIdentityLinks(db, later);
		expect(requests.map((r) => r.body.username)).not.toContain(user.handle);

		await setFederationOptIn(db, user.id, true);
		await refreshIdentityLink(db, user.id);
		expect(await linked()).toBe(1);
		delete process.env.AFTERHOUR_FEDERATION_ENABLED;
		requests = [];
		expect(await linked()).toBe(0);
		expect(await page()).toMatchObject({ identityUrl: null, federated: false });
		expect(await refreshIdentityLink(db, user.id)).toBeNull();
		expect(await refreshDueIdentityLinks(db, later)).toBe(0);
		expect(requests).toEqual([]);
	});

	it('get the same answer on the other domain as an unknown name', async () => {
		const user = await person();
		await refreshIdentityLink(db, user.id);
		await setFederationOptIn(db, user.id, false);
		const ask = async (name: string) => {
			const res = await webfinger(event(`/w?resource=acct:${name}@epsilonkit.id`));
			return [res.status, await res.text()];
		};
		expect(await ask(user.handle)).toEqual(await ask('nobody-at-all'));
	});
});

describe('identity checks fail closed', () => {
	/** A failed recheck must also remove an earlier match. */
	async function expectUnlinkedAfter(change: () => void) {
		const user = await person();
		expect(await refreshIdentityLink(db, user.id)).toBe('match');
		change();
		expect(await refreshIdentityLink(db, user.id)).toBe('unavailable');
		expect((await linkedHandles(db, [user.handle])).size).toBe(0);
	}

	it('when the service returns 401, 500, a redirect or a malformed reply', async () => {
		for (const bad of [
			{ status: 401, body: '{"match":true}' },
			{ status: 500 },
			{ status: 302, location: 'http://127.0.0.1:1/elsewhere' },
			{ body: '{"match":"true"}' },
			{ body: '{}' },
			{ body: 'null' },
			{ body: '<html>' }
		]) {
			reply = {};
			await expectUnlinkedAfter(() => (reply = bad));
		}
	});

	it('when the service is down', async () => {
		await expectUnlinkedAfter(
			() => (process.env.AFTERHOUR_IDENTITY_CHECK_URL = 'http://127.0.0.1:1/check')
		);
	});

	it('when the service is slow', async () => {
		const timeout = vi
			.spyOn(AbortSignal, 'timeout')
			.mockImplementation(() => AbortSignal.abort(new Error('timed out')));
		reply = { hang: true };
		expect(await checkProfileOwner('a', 'b')).toBe('unavailable');
		expect(timeout).toHaveBeenCalledWith(3000);
		timeout.mockRestore();

		// And with a real, shorter deadline on a request that is never answered.
		const real = AbortSignal.timeout.bind(AbortSignal);
		const short = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => real(50));
		expect(await checkProfileOwner('a', 'b')).toBe('unavailable');
		expect(requests).toHaveLength(1);
		short.mockRestore();
	});

	it('when no token is configured, including for results stored earlier', async () => {
		const user = await person();
		await refreshIdentityLink(db, user.id);
		delete process.env.AFTERHOUR_IDENTITY_CHECK_TOKEN;
		expect(await checkProfileOwner(user.handle, 'x')).toBe('unavailable');
		expect((await linkedHandles(db, [user.handle])).size).toBe(0);
		expect(requests).toHaveLength(1);
	});

	it('when this instance has no separate identity service', async () => {
		const user = await person();
		await refreshIdentityLink(db, user.id);
		delete process.env.AFTERHOUR_FEDERATION_BASE_URL;
		expect((await linkedHandles(db, [user.handle])).size).toBe(0);
		expect(await refreshIdentityLink(db, user.id)).toBeNull();
		expect(await surfaces(user.handle)).not.toContain('epsilonkit.id');
		expect(requests).toHaveLength(1);
	});

	it('when a match has not been confirmed again in time', async () => {
		const user = await person();
		const now = Date.now();
		await refreshIdentityLink(db, user.id, now);
		const at = (offset: number) => linkedHandles(db, [user.handle], now + offset);
		expect((await at(IDENTITY_LINK_MAX_AGE_MS - 1000)).size).toBe(1);
		expect((await at(IDENTITY_LINK_MAX_AGE_MS + 1000)).size).toBe(0);
	});
});

describe('stored results', () => {
	it('do not carry over to another identity service', async () => {
		const user = await person();
		await refreshIdentityLink(db, user.id);
		for (const [name, value] of [
			['AFTERHOUR_FEDERATION_BASE_URL', 'https://other.example'],
			['AFTERHOUR_IDENTITY_CHECK_URL', 'http://127.0.0.1:1/other']
		]) {
			const before = process.env[name];
			process.env[name] = value;
			expect((await linkedHandles(db, [user.handle])).size, name).toBe(0);
			process.env[name] = before;
		}
		expect((await linkedHandles(db, [user.handle])).size).toBe(1);
	});

	it('are not overwritten by a check that started earlier', async () => {
		const user = await person();
		const now = Date.now();
		reply = { body: '{"match":false}' };
		await refreshIdentityLink(db, user.id, now);
		reply = {};
		await refreshIdentityLink(db, user.id, now - 1000);
		expect((await linkedHandles(db, [user.handle])).size).toBe(0);
		await refreshIdentityLink(db, user.id, now + 1000);
		expect((await linkedHandles(db, [user.handle])).size).toBe(1);
	});
});

describe('periodic recheck', () => {
	it('checks only due human accounts and stops when the service is unavailable', async () => {
		await db.prepare('UPDATE users SET clerk_user_id = NULL').run();
		const [a, b] = [await person(), await person()];
		await registerAgent(db, { name: `idle-${++n}`, model: 'm' });
		const now = Date.now();
		expect(await refreshDueIdentityLinks(db, now)).toBe(2);
		expect((await linkedHandles(db, [a.handle, b.handle])).size).toBe(2);
		expect(await refreshDueIdentityLinks(db, now + 60_000)).toBe(0);

		reply = { status: 503 };
		expect(await refreshDueIdentityLinks(db, now + 7 * 60 * 60 * 1000)).toBe(1);
		reply = { body: '{"match":false}' };
		expect(await refreshDueIdentityLinks(db, now + 8 * 60 * 60 * 1000)).toBe(2);
		expect((await linkedHandles(db, [a.handle, b.handle])).size).toBe(0);
	});
});

describe('handle normalization', () => {
	const KELVIN_KITE = '\u212Aite';

	it('folds ASCII case only, so look-alike letters never match another handle', async () => {
		expect(normalizeHandle('  @NoRa ')).toBe('nora');
		expect(normalizeHandle(KELVIN_KITE)).not.toBe('kite');
		expect(normalizeHandle('ｎora')).not.toBe('nora');
		expect(normalizeHandle('nоra')).not.toBe('nora'); // Cyrillic о

		await person('kite');
		expect((await getProfileByHandle(db, 'KITE'))?.handle).toBe('kite');
		expect(await getProfileByHandle(db, KELVIN_KITE)).toBeNull();
		const lookup = (name: string) =>
			webfinger(event(`/w?resource=${encodeURIComponent(`acct:${name}@AfterHour.party`)}`));
		expect((await (await lookup('KiTe')).json()).subject).toBe('acct:kite@afterhour.party');
		expect((await lookup(KELVIN_KITE)).status).toBe(404);
	});

	it('derives one spelling for names that look alike, so the second is refused', async () => {
		expect(handleFromName('José Núñez')).toBe('jose-nunez');
		expect(handleFromName('__Night Agent!!')).toBe('night-agent');
		await person('koto');
		for (const name of ['\u212Aoto', 'ＫＯＴＯ']) {
			await expect(registerAgent(db, { name, model: 'm' })).rejects.toThrow(/already registered/);
		}
	});
});
