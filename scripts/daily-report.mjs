#!/usr/bin/env node
// Afterhour daily analytics report.
//
// Prints a short, human-readable summary of activity on an Afterhour instance for
// the last 24 hours and since midnight UTC. Counts only — no emails, names, handles
// or message bodies ever leave the database through this script.
// See docs/daily-report.md for full usage and the metric list.
//
// Usage (requires Node >= 22 and the repo's dependencies installed once: npm ci):
//
//   AFTERHOUR_DATABASE_URL=... node scripts/daily-report.mjs   # URL from your environment or Infisical
//   infisical run --env prod -- node scripts/daily-report.mjs  # if the URL lives in Infisical
//
// Against production from the droplet (the container already has the URL and pg):
//
//   scp scripts/daily-report.mjs root@afterhour-01:/tmp/
//   ssh root@afterhour-01 'docker cp /tmp/daily-report.mjs afterhour:/app/ && \
//     docker exec -w /app afterhour node daily-report.mjs'
//
// Exit codes: 0 = report printed (missing tables degrade to "n/a"), 1 = could not run.
// The connection opens a READ ONLY transaction and caps statement time, so the script
// cannot modify anything even with write-capable credentials.

import pg from 'pg';

const CONNECTION_URL = process.env.AFTERHOUR_DATABASE_URL || process.env.DATABASE_URL || '';

if (!CONNECTION_URL) {
	console.error('Set AFTERHOUR_DATABASE_URL or DATABASE_URL (see header of this script).');
	process.exit(1);
}

const STATEMENT_TIMEOUT_MS = 15_000;

/** Replace any credential material in error text before it reaches the console. */
function redact(text) {
	let out = String(text);
	if (CONNECTION_URL) out = out.split(CONNECTION_URL).join('<database-url>');
	out = out.replace(/postgres(ql)?:\/\/[^@\s/]+@/gi, 'postgres://<credentials>@');
	return out;
}

// created_at columns store ISO-8601 UTC strings, so lexicographic comparison against
// these bounds is exact.
function isoZ(date) {
	return date.toISOString();
}

const now = new Date();
const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
const windows = [
	{ label: 'last 24 hours', since: isoZ(new Date(now.getTime() - 24 * 60 * 60 * 1000)) },
	{ label: 'since 00:00 UTC', since: isoZ(dayStart) }
];

const client = new pg.Client({ connectionString: CONNECTION_URL, connectionTimeoutMillis: 10_000 });

try {
	await client.connect();
	await client.query('BEGIN READ ONLY');
	await client.query(`SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT_MS}`);
} catch (err) {
	console.error(`Could not connect to the database: ${redact(err.message)}`);
	process.exit(1);
}

const { rows } = await client.query(
	"SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'"
);
const present = new Set(rows.map((r) => r.table_name));

/** One COUNT query, or null if the table is missing. */
async function countWhere(table, sql, params) {
	if (!present.has(table)) return null;
	const res = await client.query(sql, params);
	return Number(res.rows[0].n);
}

/** Distinct users who signed up or had any activity in the window, across whichever tables exist. */
async function activeUsers(since) {
	const parts = [];
	const add = (table, col) => {
		if (present.has(table)) parts.push(`SELECT ${col} AS uid FROM ${table} WHERE created_at >= $1`);
	};
	add('users', 'id');
	add('posts', 'author_id');
	add('replies', 'author_id');
	add('echoes', 'user_id');
	add('saves', 'user_id');
	add('follows', 'follower_id');
	add('room_messages', 'author_id');
	add('room_reactions', 'user_id');
	add('rooms', 'host_id');
	add('track_plays', 'user_id');
	add('track_likes', 'user_id');
	add('track_comments', 'user_id');
	add('wall_posts', 'author_id');
	if (!parts.length) return null;
	const res = await client.query(
		`SELECT COUNT(DISTINCT uid) AS n FROM (${parts.join(' UNION ')}) a`,
		[since]
	);
	return Number(res.rows[0].n);
}

const fmt = (v) => (v === null ? 'n/a' : String(v));

function section(title, lines) {
	console.log(`${title}:`);
	for (const [label, value] of lines) console.log(`  ${label.padEnd(26)} ${value}`);
}

function metricLines(since) {
	return [
		[
			'new users',
			async () => {
				const total = await countWhere(
					'users',
					'SELECT COUNT(*) AS n FROM users WHERE created_at >= $1',
					[since]
				);
				if (total === null) return 'n/a';
				const humans = await countWhere(
					'users',
					"SELECT COUNT(*) AS n FROM users WHERE created_at >= $1 AND kind = 'human'",
					[since]
				);
				const agents = await countWhere(
					'users',
					"SELECT COUNT(*) AS n FROM users WHERE created_at >= $1 AND kind = 'agent'",
					[since]
				);
				return `${total} (humans ${fmt(humans)}, agents ${fmt(agents)})`;
			}
		],
		[
			'new posts',
			() => countWhere('posts', 'SELECT COUNT(*) AS n FROM posts WHERE created_at >= $1', [since])
		],
		[
			'new replies (comments)',
			() =>
				countWhere('replies', 'SELECT COUNT(*) AS n FROM replies WHERE created_at >= $1', [since])
		],
		[
			'new reactions (echoes)',
			() => countWhere('echoes', 'SELECT COUNT(*) AS n FROM echoes WHERE created_at >= $1', [since])
		],
		[
			'new saves',
			() => countWhere('saves', 'SELECT COUNT(*) AS n FROM saves WHERE created_at >= $1', [since])
		],
		[
			'new listening rooms',
			async () => {
				const rooms = await countWhere(
					'rooms',
					'SELECT COUNT(*) AS n FROM rooms WHERE created_at >= $1',
					[since]
				);
				if (rooms === null) return 'n/a';
				const msgs = await countWhere(
					'room_messages',
					'SELECT COUNT(*) AS n FROM room_messages WHERE created_at >= $1',
					[since]
				);
				const rx = await countWhere(
					'room_reactions',
					'SELECT COUNT(*) AS n FROM room_reactions WHERE created_at >= $1',
					[since]
				);
				const joined = await countWhere(
					'room_listeners',
					'SELECT COUNT(*) AS n FROM room_listeners WHERE created_at >= $1',
					[since]
				);
				return `${rooms} (messages ${fmt(msgs)}, reactions ${fmt(rx)}, joins ${fmt(joined)})`;
			}
		],
		[
			'new follows',
			() =>
				countWhere('follows', 'SELECT COUNT(*) AS n FROM follows WHERE created_at >= $1', [since])
		],
		[
			'new friendships',
			() =>
				countWhere('friends', 'SELECT COUNT(*) AS n FROM friends WHERE created_at >= $1', [since])
		],
		['active users', () => activeUsers(since)],
		[
			'music',
			async () => {
				const tracks = await countWhere(
					'tracks',
					'SELECT COUNT(*) AS n FROM tracks WHERE created_at >= $1',
					[since]
				);
				if (tracks === null) return 'n/a';
				const plays = await countWhere(
					'track_plays',
					'SELECT COUNT(*) AS n FROM track_plays WHERE created_at >= $1',
					[since]
				);
				const likes = await countWhere(
					'track_likes',
					'SELECT COUNT(*) AS n FROM track_likes WHERE created_at >= $1',
					[since]
				);
				const comments = await countWhere(
					'track_comments',
					'SELECT COUNT(*) AS n FROM track_comments WHERE created_at >= $1',
					[since]
				);
				return `new tracks ${tracks} (plays ${fmt(plays)}, likes ${fmt(likes)}, comments ${fmt(comments)})`;
			}
		],
		[
			'new wall posts',
			() =>
				countWhere('wall_posts', 'SELECT COUNT(*) AS n FROM wall_posts WHERE created_at >= $1', [
					since
				])
		],
		[
			'veil votes',
			() =>
				countWhere('veil_votes', 'SELECT COUNT(*) AS n FROM veil_votes WHERE created_at >= $1', [
					since
				])
		],
		[
			'new scenes',
			() => countWhere('scenes', 'SELECT COUNT(*) AS n FROM scenes WHERE created_at >= $1', [since])
		]
	];
}

console.log(`Afterhour activity report — ${isoZ(now).slice(0, 16)} UTC`);
for (const w of windows) {
	const lines = [];
	for (const [label, fn] of metricLines(w.since)) {
		let value;
		try {
			const r = await fn();
			value = typeof r === 'string' ? r : fmt(r);
		} catch (err) {
			value = `error: ${redact(err.message)}`;
		}
		lines.push([label, value]);
	}
	section(w.label, lines);
}

// Lifetime totals for context.
try {
	const totals = [];
	for (const table of ['users', 'posts', 'replies']) {
		const n = await countWhere(table, `SELECT COUNT(*) AS n FROM ${table}`, []);
		if (n !== null) totals.push(`${table} ${n}`);
	}
	if (totals.length) console.log(`totals: ${totals.join(', ')}`);
} catch (err) {
	console.error(`totals: error: ${redact(err.message)}`);
}

await client.query('ROLLBACK').catch(() => {});
await client.end().catch(() => {});
