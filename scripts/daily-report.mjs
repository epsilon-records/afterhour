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
//   node scripts/daily-report.mjs --chart --png                 # also write a brand-styled chart
//
// --chart [path] writes an SVG of daily trends for the last 7 and 30 days (new users
// humans vs agents, posts, active users, listening rooms) with the last-24h summary up
// top. --png [path] additionally rasterizes it with whatever converter is installed
// (cairosvg, rsvg-convert, resvg, inkscape or ImageMagick) — that PNG is what you post
// to Slack; see docs/daily-report.md for the morning-report upload. Chart failures never
// stop the text report (plain-text fallback).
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
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const argv = process.argv.slice(2);

/** Value of a `--flag [path]` CLI option: undefined if absent, true if bare, else the path. */
function flag(name) {
	const i = argv.indexOf(name);
	if (i === -1) return undefined;
	const v = argv[i + 1];
	return v && !v.startsWith('-') ? v : true;
}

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

/** The tables whose rows count toward "active users", with the column holding the actor. */
function activitySources() {
	const srcs = [];
	const add = (table, col) => {
		if (present.has(table)) srcs.push({ table, col });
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
	return srcs;
}

/** Distinct users who signed up or had any activity in the window, across whichever tables exist. */
async function activeUsers(since) {
	const parts = activitySources().map(
		(s) => `SELECT ${s.col} AS uid FROM ${s.table} WHERE created_at >= $1`
	);
	if (!parts.length) return null;
	const res = await client.query(
		`SELECT COUNT(DISTINCT uid) AS n FROM (${parts.join(' UNION ')}) a`,
		[since]
	);
	return Number(res.rows[0].n);
}

/** Per-UTC-day activity counts (day -> distinct actors) for the given ISO since bound. */
async function activeDaily(since) {
	const parts = activitySources().map(
		(s) =>
			`SELECT substr(created_at, 1, 10) AS d, ${s.col} AS uid FROM ${s.table} WHERE created_at >= $1`
	);
	if (!parts.length) return null;
	const res = await client.query(
		`SELECT d, COUNT(DISTINCT uid)::int AS n FROM (${parts.join(' UNION ALL ')}) a GROUP BY d`,
		[since]
	);
	return new Map(res.rows.map((r) => [r.d, r.n]));
}

/** Per-UTC-day counts for one table, or null when the table is missing. */
async function dailyCounts(table, since) {
	if (!present.has(table)) return null;
	const res = await client.query(
		`SELECT substr(created_at, 1, 10) AS d, COUNT(*)::int AS n FROM ${table} WHERE created_at >= $1 GROUP BY d`,
		[since]
	);
	return new Map(res.rows.map((r) => [r.d, r.n]));
}

/** Per-day new-user counts split by kind, or null when the users table is missing. */
async function usersByKindDaily(since) {
	if (!present.has('users')) return null;
	const res = await client.query(
		'SELECT substr(created_at, 1, 10) AS d, kind, COUNT(*)::int AS n FROM users WHERE created_at >= $1 GROUP BY d, kind',
		[since]
	);
	const humans = new Map();
	const agents = new Map();
	for (const r of res.rows) (r.kind === 'agent' ? agents : humans).set(r.d, r.n);
	return { humans, agents };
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
let totalsLine = '';
try {
	const totals = [];
	for (const table of ['users', 'posts', 'replies']) {
		const n = await countWhere(table, `SELECT COUNT(*) AS n FROM ${table}`, []);
		if (n !== null) totals.push(`${table} ${n}`);
	}
	if (totals.length) totalsLine = totals.join(', ');
	if (totalsLine) console.log(`totals: ${totalsLine}`);
} catch (err) {
	console.error(`totals: error: ${redact(err.message)}`);
}

// --- Chart (--chart [path], --png [path]) -------------------------------------------

// Brand tokens from src/app.css: neobrutalism panels with hard borders, the orange
// accent and lilac, DM Mono labels on the near-black ink background.
const BRAND = {
	bg: '#101010',
	panel: '#181818',
	border: '#3c3c3c',
	grid: '#2c2c2c',
	paper: '#f8f5e9',
	muted: '#8f8f8f',
	orange: '#ff693c',
	orangeSoft: '#ff8259',
	lilac: '#c7d2fe'
};
const MONO = "'DM Mono', ui-monospace, Menlo, monospace";
const SANS = "'Inter', system-ui, sans-serif";

const esc = (s) =>
	String(s)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');

function txt(
	x,
	y,
	str,
	{ size = 10, fill = BRAND.muted, mono = true, anchor = 'start', weight = 400, spacing = 0 } = {}
) {
	const sp = spacing ? ` letter-spacing="${spacing}"` : '';
	return `<text x="${x}" y="${y}" font-family="${mono ? MONO : SANS}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}"${sp}>${esc(str)}</text>`;
}

function rect(x, y, w, h, fill, stroke = '', sw = 2) {
	const s = stroke ? ` stroke="${stroke}" stroke-width="${sw}"` : '';
	return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"${s}/>`;
}

/**
 * One neobrutalist bar panel: stacked (or plain) daily bars over the given days.
 * `series` items: { name, color, values: number[] | null }. null values = table absent.
 */
function barPanel(px, py, pw, ph, title, series, days) {
	const parts = [
		rect(px, py, pw, ph, BRAND.panel, BRAND.border),
		txt(px + 12, py + 22, title, { size: 10, spacing: 1.5 })
	];
	const absent = series.every((s) => s.values === null);
	if (absent) {
		parts.push(
			txt(px + pw / 2, py + ph / 2, 'n/a', { size: 14, fill: BRAND.muted, anchor: 'middle' })
		);
		return parts.join('');
	}
	const legend = series.filter((s) => s.name);
	let lx = px + pw - 12;
	for (const s of legend.slice().reverse()) {
		const label = s.name.toUpperCase();
		const wgt = label.length * 6.4;
		lx -= wgt;
		parts.push(txt(lx, py + 22, label, { size: 8.5, fill: BRAND.muted }));
		lx -= 14;
		parts.push(rect(lx, py + 14, 9, 9, s.color));
		lx -= 14;
	}
	const left = px + 12;
	const plotW = pw - 24;
	const baseline = py + ph - 30;
	const top = py + 40;
	const data = series.map((s) => s.values ?? new Array(days.length).fill(0));
	const totals = days.map((_, i) => data.reduce((sum, vals) => sum + vals[i], 0));
	const maxV = Math.max(1, ...totals);
	const slot = plotW / days.length;
	const barW = Math.min(30, Math.max(3, slot * 0.66));
	const quiet = totals.every((t) => t === 0);
	parts.push(
		`<line x1="${left}" y1="${baseline}" x2="${left + plotW}" y2="${baseline}" stroke="${BRAND.grid}" stroke-width="2"/>`
	);
	for (let i = 0; i < days.length; i++) {
		const cx = left + slot * (i + 0.5);
		let acc = 0;
		for (const vals of data) {
			const v = vals[i];
			if (!v) continue;
			const h = Math.max(1.5, (v / maxV) * (baseline - top));
			const y = baseline - acc - h;
			const stroke = i === days.length - 1 ? ` stroke="${BRAND.paper}" stroke-width="1"` : '';
			parts.push(
				`<rect x="${(cx - barW / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" fill="${series[data.indexOf(vals)].color}"${stroke}/>`
			);
			acc += h;
		}
		if (days.length <= 10) {
			if (!quiet) {
				parts.push(
					txt(cx, baseline - acc - 7, String(totals[i]), {
						size: 9,
						fill: BRAND.paper,
						anchor: 'middle'
					})
				);
			}
			parts.push(
				txt(cx, baseline + 16, days[i].slice(5).replace('-', '/'), { size: 8.5, anchor: 'middle' })
			);
		} else {
			if (i % 5 === 0 || i === days.length - 1) {
				parts.push(
					txt(cx, baseline + 16, days[i].slice(5).replace('-', '/'), {
						size: 8.5,
						anchor: 'middle'
					})
				);
			}
			// Label the tallest bar once, wherever it first occurs.
			if (totals[i] === maxV && maxV > 0 && totals.indexOf(maxV) === i) {
				parts.push(
					txt(cx, baseline - acc - 6, String(totals[i]), {
						size: 9,
						fill: BRAND.paper,
						anchor: 'middle'
					})
				);
			}
		}
	}
	if (quiet) {
		parts.push(
			txt(px + pw / 2, (baseline + top) / 2, 'all quiet', {
				size: 10,
				fill: BRAND.muted,
				anchor: 'middle'
			})
		);
	}
	if (days.length > 10) {
		const cxLast = left + slot * (days.length - 0.5);
		parts.push(
			txt(cxLast, baseline + 26, 'today', { size: 8.5, fill: BRAND.orange, anchor: 'middle' })
		);
	}
	return parts.join('');
}

function statCard(x, y, w, h, label, value, accent) {
	return (
		rect(x, y, w, h, BRAND.panel, BRAND.border) +
		rect(x + w - 26, y + 14, 10, 10, accent) +
		txt(x + 14, y + 26, label, { size: 9.5, spacing: 1.5 }) +
		txt(x + 14, y + 66, value === null ? 'n/a' : String(value), {
			size: 30,
			fill: BRAND.paper,
			mono: false,
			weight: 800
		}) +
		rect(x + 14, y + h - 12, 26, 4, accent)
	);
}

async function buildChart(days30) {
	const since30 = `${days30[0]}T00:00:00.000Z`; // ISO bound matching the text columns exactly
	// Sequential: one client, and pg deprecates overlapping query() calls.
	const kinds = await usersByKindDaily(since30);
	const posts = await dailyCounts('posts', since30);
	const active = await activeDaily(since30);
	const rooms = await dailyCounts('rooms', since30);
	const align = (map) => (map === null ? null : days30.map((d) => map.get(d) ?? 0));
	const series = [
		{
			title: 'NEW USERS',
			items: [
				{ name: 'HUMANS', color: BRAND.lilac, values: align(kinds?.humans) },
				{ name: 'AGENTS', color: BRAND.orange, values: align(kinds?.agents) }
			]
		},
		{ title: 'POSTS', items: [{ color: BRAND.orange, values: align(posts) }] },
		{ title: 'ACTIVE USERS', items: [{ color: BRAND.lilac, values: align(active) }] },
		{ title: 'LISTENING ROOMS', items: [{ color: BRAND.orangeSoft, values: align(rooms) }] }
	];

	// 24-hour headline numbers for the summary cards.
	const since24 = isoZ(new Date(now.getTime() - 24 * 60 * 60 * 1000));
	let users24 = null;
	if (present.has('users')) {
		const r = await client.query(
			"SELECT COUNT(*)::int AS n, COUNT(*) FILTER (WHERE kind = 'human')::int AS h, COUNT(*) FILTER (WHERE kind = 'agent')::int AS a FROM users WHERE created_at >= $1",
			[since24]
		);
		users24 = r.rows[0];
	}
	const posts24 = await countWhere(
		'posts',
		'SELECT COUNT(*) AS n FROM posts WHERE created_at >= $1',
		[since24]
	);
	const active24 = await activeUsers(since24);
	const rooms24 = await countWhere(
		'rooms',
		'SELECT COUNT(*) AS n FROM rooms WHERE created_at >= $1',
		[since24]
	);

	const W = 1240;
	const M = 32;
	const cardW = 282;
	const gap = 16;
	const H = 744;
	const body = [
		rect(0, 0, W, H, BRAND.bg),
		rect(M, 40, 13, 13, BRAND.orange),
		txt(M + 22, 52, 'AFTERHOUR', {
			size: 19,
			fill: BRAND.paper,
			mono: false,
			weight: 800,
			spacing: 1
		}),
		txt(M + 168, 52, `DAILY — ${isoZ(now).slice(0, 10)} UTC`, { size: 11, spacing: 1 }),
		txt(W - M, 52, 'COUNTS ONLY · NO PERSONAL DATA', { size: 9, anchor: 'end', spacing: 1 }),
		txt(M, 82, 'LAST 24 HOURS', { size: 10, spacing: 2 }),
		statCard(M, 92, cardW, 92, 'NEW USERS', users24 ? users24.n : null, BRAND.orange),
		statCard(M + (cardW + gap), 92, cardW, 92, 'POSTS', posts24, BRAND.orangeSoft),
		statCard(M + 2 * (cardW + gap), 92, cardW, 92, 'ACTIVE USERS', active24, BRAND.lilac),
		statCard(M + 3 * (cardW + gap), 92, cardW, 92, 'LISTENING ROOMS', rooms24, BRAND.lilac),
		txt(M, 212, 'DAILY · LAST 7 DAYS', { size: 10, spacing: 2 }),
		...series.map((p, i) =>
			barPanel(
				M + i * (cardW + gap),
				222,
				cardW,
				216,
				p.title,
				p.items.map((s) => ({ ...s, values: s.values?.slice(-7) })),
				days30.slice(-7)
			)
		),
		txt(M, 466, 'DAILY · LAST 30 DAYS', { size: 10, spacing: 2 }),
		...series.map((p, i) =>
			barPanel(M + i * (cardW + gap), 476, cardW, 216, p.title, p.items, days30)
		),
		txt(
			M,
			726,
			`Generated ${isoZ(now).slice(0, 16)} UTC by scripts/daily-report.mjs — read-only summary of afterhour.party activity`,
			{ size: 9 }
		)
	];
	const users24Line = users24
		? `+${users24.n} users (${users24.h} human, ${users24.a} agent) · `
		: '';
	return {
		svg: `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${MONO}">\n${body.join('\n')}\n</svg>\n`,
		oneliner: `${users24Line}${posts24 ?? '–'} posts · ${rooms24 ?? '–'} rooms · ${active24 ?? '–'} active · totals: ${totalsLine || 'n/a'}`
	};
}

/** Best-effort SVG -> PNG with whatever rasterizer this machine has; null if none. */
function svgToPng(svgPath, pngPath, width) {
	const candidates = [
		['cairosvg', [svgPath, '-o', pngPath, '--output-width', String(width)]],
		['rsvg-convert', ['-w', String(width), '-o', pngPath, svgPath]],
		['resvg', ['-w', String(width), svgPath, pngPath]],
		[
			'inkscape',
			['--export-type=png', `--export-filename=${pngPath}`, `--export-width=${width}`, svgPath]
		],
		['magick', [svgPath, pngPath]],
		['convert', [svgPath, pngPath]]
	];
	for (const [bin, args] of candidates) {
		const r = spawnSync(bin, args, { encoding: 'utf8', timeout: 60_000 });
		if (r.error && r.error.code === 'ENOENT') continue;
		if (!r.error && r.status === 0) return bin;
	}
	return null;
}

const chartFlag = flag('--chart');
const pngFlag = flag('--png');
if (chartFlag !== undefined || pngFlag !== undefined) {
	try {
		const days30 = [];
		for (let i = 29; i >= 0; i--) {
			days30.push(isoZ(new Date(dayStart.getTime() - i * 86400000)).slice(0, 10));
		}
		const { svg, oneliner } = await buildChart(days30);
		const base =
			typeof chartFlag === 'string'
				? resolve(chartFlag)
				: resolve(`daily-report-${isoZ(now).slice(0, 10)}.svg`);
		const svgPath = base.replace(/\.svg$/, '') + '.svg';
		writeFileSync(svgPath, svg);
		console.log(`chart: ${svgPath}`);
		if (pngFlag !== undefined) {
			const pngPath = (
				typeof pngFlag === 'string' ? resolve(pngFlag) : svgPath.replace(/\.svg$/, '.png')
			).replace(/\.png$/, '.png');
			const bin = svgToPng(svgPath, pngPath, 1240);
			console.log(
				bin
					? `png: ${pngPath} (via ${bin})`
					: 'png: skipped (no SVG converter installed; pipx install cairosvg or apt install librsvg2-bin)'
			);
		}
		console.log(`one-line: ${oneliner}`);
	} catch (err) {
		console.error(`chart: skipped (${redact(err.message)}) — text report above stands as fallback`);
	}
}

await client.query('ROLLBACK').catch(() => {});
await client.end().catch(() => {});
