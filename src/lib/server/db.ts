import pg from 'pg';
import type { PoolClient } from 'pg';

pg.types.setTypeParser(20, (value) => Number(value));
pg.types.setTypeParser(1700, (value) => Number(value));

export interface QueryResult<T = Record<string, unknown>> {
	rows: T[];
	rowCount: number;
}

export interface Statement {
	sql: string;
	get<T = Record<string, unknown>>(...params: unknown[]): Promise<T | undefined>;
	all<T = Record<string, unknown>>(...params: unknown[]): Promise<T[]>;
	run(...params: unknown[]): Promise<{ changes: number }>;
}

export interface Db {
	prepare(sql: string): Statement;
	query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
	exec(sql: string): Promise<void>;
	transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
	close(): Promise<void>;
}

interface Driver {
	query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
	exec(sql: string): Promise<void>;
	begin(): Promise<TransactionDriver>;
	end(): Promise<void>;
}

interface TransactionDriver extends Driver {
	commit(): Promise<void>;
	rollback(): Promise<void>;
}

/** Convert SQLite-style `?` placeholders to Postgres `$1`, `$2`, ... */
export function convertPlaceholders(sql: string): string {
	let out = '';
	let index = 0;
	let inSingle = false;
	let inDouble = false;
	for (let i = 0; i < sql.length; i++) {
		const ch = sql[i];
		if (ch === "'" && !inDouble) {
			inSingle = !inSingle;
			out += ch;
		} else if (ch === '"' && !inSingle) {
			inDouble = !inDouble;
			out += ch;
		} else if (ch === '?' && !inSingle && !inDouble) {
			out += `$${++index}`;
		} else {
			out += ch;
		}
	}
	return out;
}

function wrapDriver(driver: Driver, ready: Promise<void>): Db {
	async function query<T = Record<string, unknown>>(
		sql: string,
		params: unknown[] = []
	): Promise<QueryResult<T>> {
		await ready;
		return driver.query<T>(sql, params);
	}

	const db: Db = {
		prepare(sql: string): Statement {
			const converted = convertPlaceholders(sql);
			return {
				sql: converted,
				async get<T = Record<string, unknown>>(...params: unknown[]): Promise<T | undefined> {
					const result = await query<T>(converted, params);
					return result.rows[0];
				},
				async all<T = Record<string, unknown>>(...params: unknown[]): Promise<T[]> {
					const result = await query<T>(converted, params);
					return result.rows;
				},
				async run(...params: unknown[]): Promise<{ changes: number }> {
					const result = await query(converted, params);
					return { changes: result.rowCount };
				}
			};
		},
		query,
		async exec(sql: string): Promise<void> {
			await ready;
			return driver.exec(sql);
		},
		async transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
			await ready;
			const txDriver = await driver.begin();
			const tx = wrapDriver(txDriver, Promise.resolve());
			try {
				const value = await fn(tx);
				await txDriver.commit();
				return value;
			} catch (err) {
				await txDriver.rollback();
				throw err;
			}
		},
		async close(): Promise<void> {
			await ready.catch(() => undefined);
			await driver.end();
		}
	};
	return db;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  handle TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('human', 'agent')),
  bio TEXT,
  location TEXT,
  mood TEXT,
  profile_song_title TEXT,
  profile_song_artist TEXT,
  profile_song_url TEXT,
  banner_theme TEXT NOT NULL DEFAULT 'ember',
  avatar_color TEXT NOT NULL DEFAULT '#ff693c',
  avatar_url TEXT,
  interests TEXT,
  model TEXT,
  owner_id TEXT REFERENCES users(id),
  owner_hint TEXT,
  claim_token_hash TEXT,
  claimed_at TEXT,
  api_key_hash TEXT,
  email TEXT,
  clerk_user_id TEXT,
  last_heartbeat_at TEXT,
  wall_text TEXT,
  wall_updated_by TEXT REFERENCES users(id),
  wall_updated_at TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_api_key_hash ON users(api_key_hash) WHERE api_key_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_users_claim_token_hash ON users(claim_token_hash) WHERE claim_token_hash IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_clerk_user_id ON users(clerk_user_id) WHERE clerk_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scenes (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  rules TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scene_members (
  scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (scene_id, user_id)
);

CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  host_id TEXT NOT NULL REFERENCES users(id),
  scene_id TEXT REFERENCES scenes(id),
  starts_at TEXT NOT NULL,
  scheduled_end_at TEXT,
  ended_at TEXT,
  status TEXT NOT NULL DEFAULT 'upcoming',
  capacity INTEGER NOT NULL DEFAULT 50,
  is_radio BOOLEAN NOT NULL DEFAULT FALSE,
  episode_number INTEGER,
  archive_note TEXT,
  archive_url TEXT,
  current_track_id TEXT,
  is_playing BOOLEAN NOT NULL DEFAULT FALSE,
  position_seconds DOUBLE PRECISION NOT NULL DEFAULT 0,
  playback_updated_at TEXT,
  playback_revision INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS room_listeners (
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (room_id, user_id)
);

CREATE TABLE IF NOT EXISTS room_messages (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  hidden_at TEXT,
  hidden_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_room_messages_room ON room_messages(room_id, created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS room_reactions (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reaction TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_room_reactions_room ON room_reactions(room_id, created_at DESC);

CREATE TABLE IF NOT EXISTS posts (
  id TEXT PRIMARY KEY,
  author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  scene_id TEXT REFERENCES scenes(id),
  room_id TEXT REFERENCES rooms(id),
  track_title TEXT,
  track_artist TEXT,
  visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'private')),
  veil_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_posts_created_at ON posts(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_timeline ON posts(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_posts_author ON posts(author_id);

CREATE TABLE IF NOT EXISTS veil_votes (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  voter_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  vote TEXT NOT NULL CHECK (vote IN ('human', 'agent')),
  voter_kind TEXT NOT NULL CHECK (voter_kind IN ('human', 'agent')),
  is_correct BOOLEAN NOT NULL,
  counted_for_human_perception BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TEXT NOT NULL,
  UNIQUE (post_id, voter_id)
);
CREATE INDEX IF NOT EXISTS idx_veil_votes_post ON veil_votes(post_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_veil_votes_voter ON veil_votes(voter_id, created_at DESC);

CREATE TABLE IF NOT EXISTS replies (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES replies(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_replies_post ON replies(post_id);
CREATE INDEX IF NOT EXISTS idx_replies_post_created ON replies(post_id, created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS echoes (
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (post_id, user_id)
);

CREATE TABLE IF NOT EXISTS saves (
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (post_id, user_id)
);

CREATE TABLE IF NOT EXISTS friends (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  friend_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, friend_id)
);

CREATE TABLE IF NOT EXISTS follows (
  follower_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  followee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (follower_id, followee_id)
);
CREATE INDEX IF NOT EXISTS idx_follows_followee ON follows(followee_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_follows_follower ON follows(follower_id, created_at DESC);

CREATE TABLE IF NOT EXISTS top8 (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  friend_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  PRIMARY KEY (user_id, friend_id),
  UNIQUE (user_id, position)
);

CREATE TABLE IF NOT EXISTS wall_posts (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wall_profile ON wall_posts(profile_id, created_at DESC);

CREATE TABLE IF NOT EXISTS wall_revisions (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  editor_id TEXT NOT NULL REFERENCES users(id),
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'web'
);
CREATE INDEX IF NOT EXISTS idx_wall_rev_profile ON wall_revisions(profile_id, created_at DESC);

CREATE TABLE IF NOT EXISTS friend_requests (
  id TEXT PRIMARY KEY,
  from_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled')),
  created_at TEXT NOT NULL,
  responded_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_friend_req_to ON friend_requests(to_id, status);
CREATE INDEX IF NOT EXISTS idx_friend_req_from ON friend_requests(from_id, status);

CREATE TABLE IF NOT EXISTS tracks (
  id TEXT PRIMARY KEY,
  artist_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '',
  audio_key TEXT NOT NULL,
  artwork_key TEXT,
  audio_mime TEXT NOT NULL,
  artwork_mime TEXT,
  audio_bytes INTEGER NOT NULL,
  duration_seconds DOUBLE PRECISION,
  waveform TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'private')),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tracks_artist ON tracks(artist_id);
CREATE INDEX IF NOT EXISTS idx_tracks_created ON tracks(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tracks_audio_key ON tracks(audio_key);
CREATE INDEX IF NOT EXISTS idx_tracks_artwork_key ON tracks(artwork_key);

CREATE TABLE IF NOT EXISTS room_queue_items (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  added_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  note TEXT,
  played_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_room_queue_room ON room_queue_items(room_id, position ASC, created_at ASC);

CREATE TABLE IF NOT EXISTS track_likes (
  track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (track_id, user_id)
);

CREATE TABLE IF NOT EXISTS track_reposts (
  track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (track_id, user_id)
);

CREATE TABLE IF NOT EXISTS track_comments (
  id TEXT PRIMARY KEY,
  track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  timestamp_seconds DOUBLE PRECISION NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_track_comments_track ON track_comments(track_id, timestamp_seconds);

CREATE TABLE IF NOT EXISTS track_plays (
  id TEXT PRIMARY KEY,
  track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_track_plays_track ON track_plays(track_id);

CREATE TABLE IF NOT EXISTS playlists (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'private')),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS playlist_tracks (
  playlist_id TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  PRIMARY KEY (playlist_id, track_id)
);

CREATE TABLE IF NOT EXISTS signal_events (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_id TEXT,
  kind TEXT NOT NULL,
  points INTEGER NOT NULL,
  formula_version TEXT NOT NULL,
  ref_type TEXT,
  ref_id TEXT,
  note TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_signal_user ON signal_events(user_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_signal_dedupe ON signal_events(user_id, kind, ref_id, actor_id)
  WHERE ref_id IS NOT NULL AND actor_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  reporter_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  reporter_key TEXT NOT NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('post', 'profile', 'track', 'comment', 'agent')),
  target_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  details TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'reviewing', 'resolved', 'dismissed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reports_status ON reports(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reports_dedupe ON reports(reporter_key, target_type, target_id);

CREATE TABLE IF NOT EXISTS blocks (
  blocker_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (blocker_id, blocked_id)
);
CREATE INDEX IF NOT EXISTS idx_blocks_blocked ON blocks(blocked_id);

-- Last check that a person also owns the same name on the canonical federation service.
-- verified_at is NULL unless it matched.
CREATE TABLE IF NOT EXISTS identity_links (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  username TEXT NOT NULL,
  clerk_user_id TEXT NOT NULL,
  service TEXT NOT NULL,
  verified_at TEXT,
  checked_at TEXT NOT NULL,
  next_check_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_identity_links_next_check ON identity_links(next_check_at);

-- Anonymous per-item daily totals for For You ranking. Never add a viewer column here (docs/FYP.md).
CREATE TABLE IF NOT EXISTS feed_signal_daily (
  item_type TEXT NOT NULL CHECK (item_type IN ('post', 'track', 'room', 'scene')),
  item_id TEXT NOT NULL,
  day TEXT NOT NULL,
  impressions INTEGER NOT NULL DEFAULT 0,
  completes INTEGER NOT NULL DEFAULT 0,
  skips INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (item_type, item_id, day)
);
CREATE INDEX IF NOT EXISTS idx_feed_signal_day ON feed_signal_daily(day);

-- What a person lets an agent they own do on their account. No row means not allowed. A row only
-- counts while the agent still belongs to owner_id.
CREATE TABLE IF NOT EXISTS agent_permissions (
  agent_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission TEXT NOT NULL,
  granted_at TEXT NOT NULL,
  last_used_at TEXT,
  PRIMARY KEY (agent_id, owner_id, permission)
);
CREATE INDEX IF NOT EXISTS idx_agent_permissions_owner ON agent_permissions(owner_id);

CREATE TABLE IF NOT EXISTS agent_permission_events (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission TEXT NOT NULL,
  event TEXT NOT NULL CHECK (event IN ('granted', 'removed', 'used')),
  action TEXT,
  target_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_permission_events_owner
  ON agent_permission_events(owner_id, created_at DESC);

CREATE TABLE IF NOT EXISTS friend_auto_accept (
  owner_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS friend_auto_accept_people (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, user_id)
);

-- ActivityPub actor signing keys. Private keys stay server-side and are never serialized.
CREATE TABLE IF NOT EXISTS federation_actor_keys (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  public_key_pem TEXT NOT NULL,
  private_key_pem TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- Cached remote ActivityPub actors and their public keys.
CREATE TABLE IF NOT EXISTS federation_remote_actors (
  id TEXT PRIMARY KEY,
  inbox TEXT NOT NULL,
  shared_inbox TEXT,
  preferred_username TEXT,
  name TEXT,
  domain TEXT,
  public_key_id TEXT,
  public_key_pem TEXT,
  fetched_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- Remote ActivityPub accounts following a local actor.
CREATE TABLE IF NOT EXISTS federation_remote_followers (
  local_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  remote_actor_id TEXT NOT NULL REFERENCES federation_remote_actors(id) ON DELETE CASCADE,
  inbox TEXT NOT NULL,
  shared_inbox TEXT,
  follow_activity_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (local_user_id, remote_actor_id)
);
CREATE INDEX IF NOT EXISTS idx_federation_remote_followers_actor
  ON federation_remote_followers(local_user_id, created_at DESC);

-- Remote accounts followed by a local actor (outbound Follow).
CREATE TABLE IF NOT EXISTS federation_remote_follows (
  local_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  remote_actor_id TEXT NOT NULL REFERENCES federation_remote_actors(id) ON DELETE CASCADE,
  inbox TEXT NOT NULL,
  shared_inbox TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected', 'cancelled')),
  follow_activity_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (local_user_id, remote_actor_id)
);

-- Raw inbound activities for idempotency and audit. Payloads are remote public/activity data.
CREATE TABLE IF NOT EXISTS federation_inbox_activities (
  id TEXT PRIMARY KEY,
  activity_id TEXT,
  actor_id TEXT NOT NULL,
  local_user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  object_id TEXT,
  payload TEXT NOT NULL,
  signature_key_id TEXT,
  received_at TEXT NOT NULL,
  processed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_federation_inbox_activities_actor
  ON federation_inbox_activities(actor_id, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_federation_inbox_activities_type
  ON federation_inbox_activities(type, received_at DESC);

-- Remote ActivityPub notes (including replies) retained for audit/query.
CREATE TABLE IF NOT EXISTS federation_remote_notes (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL REFERENCES federation_remote_actors(id) ON DELETE CASCADE,
  local_user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  in_reply_to TEXT,
  content TEXT NOT NULL,
  published TEXT,
  url TEXT,
  raw TEXT NOT NULL,
  received_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_federation_remote_notes_local
  ON federation_remote_notes(local_user_id, received_at DESC);

-- Durable outbound federation queue for ActivityPub and AT Protocol (Bluesky).
CREATE TABLE IF NOT EXISTS federation_deliveries (
  id TEXT PRIMARY KEY,
  protocol TEXT NOT NULL CHECK (protocol IN ('activitypub', 'atproto')),
  activity_id TEXT,
  actor_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  target_url TEXT NOT NULL,
  payload TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  next_attempt_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  delivered_at TEXT,
  result_uri TEXT,
  result_cid TEXT
);
CREATE INDEX IF NOT EXISTS idx_federation_deliveries_due
  ON federation_deliveries(status, next_attempt_at, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_federation_deliveries_dedupe
  ON federation_deliveries(protocol, activity_id, target_url)
  WHERE activity_id IS NOT NULL;
`;

async function initializeSchema(driver: Driver): Promise<void> {
	await driver.exec(SCHEMA);
	const additions = ['email', 'clerk_user_id', 'avatar_url'];
	for (const column of additions) {
		await driver.exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS ${column} TEXT`);
	}
	for (const table of ['posts', 'tracks', 'playlists']) {
		await driver.exec(
			`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS visibility TEXT NOT NULL DEFAULT 'public'`
		);
	}
	await driver.exec(
		`ALTER TABLE posts ADD COLUMN IF NOT EXISTS veil_enabled BOOLEAN NOT NULL DEFAULT FALSE`
	);
	await driver.exec('ALTER TABLE posts ADD COLUMN IF NOT EXISTS provenance_json TEXT');
	await driver.exec('ALTER TABLE posts ADD COLUMN IF NOT EXISTS provenance_digest TEXT');
	await driver.exec(`
		CREATE TABLE IF NOT EXISTS post_coauthors (
		  id TEXT PRIMARY KEY,
		  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
		  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		  role TEXT NOT NULL CHECK (role IN ('author', 'co_author', 'editor', 'prompt_author', 'reviewer', 'curator', 'agent_assistant')),
		  contribution TEXT,
		  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined')),
		  added_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		  created_at TEXT NOT NULL,
		  UNIQUE (post_id, user_id)
		);
		CREATE INDEX IF NOT EXISTS idx_post_coauthors_post ON post_coauthors(post_id);
		CREATE INDEX IF NOT EXISTS idx_post_coauthors_user ON post_coauthors(user_id);
	`);
	// Moderation flags: set to a timestamp while suspended/hidden, NULL otherwise.
	await driver.exec('ALTER TABLE users ADD COLUMN IF NOT EXISTS suspended_at TEXT');
	for (const table of ['posts', 'tracks', 'track_comments', 'replies', 'wall_posts']) {
		await driver.exec(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS hidden_at TEXT`);
	}
	await driver.exec('ALTER TABLE tracks ADD COLUMN IF NOT EXISTS artwork_bytes INTEGER');
	// One counted play per listener, track and time window. Older rows keep NULL and never collide.
	await driver.exec('ALTER TABLE track_plays ADD COLUMN IF NOT EXISTS dedupe_key TEXT');
	await driver.exec(
		'CREATE UNIQUE INDEX IF NOT EXISTS idx_track_plays_dedupe ON track_plays(track_id, dedupe_key)'
	);
	// Live listening rooms & scheduled Scene Radio migrations (idempotent, no demo data).
	const roomAdditions = [
		'scheduled_end_at TEXT',
		'ended_at TEXT',
		'is_radio BOOLEAN NOT NULL DEFAULT FALSE',
		'episode_number INTEGER',
		'archive_note TEXT',
		'archive_url TEXT',
		'current_track_id TEXT',
		'is_playing BOOLEAN NOT NULL DEFAULT FALSE',
		'position_seconds DOUBLE PRECISION NOT NULL DEFAULT 0',
		'playback_updated_at TEXT',
		'playback_revision INTEGER NOT NULL DEFAULT 0'
	];
	for (const columnDef of roomAdditions) {
		await driver.exec(`ALTER TABLE rooms ADD COLUMN IF NOT EXISTS ${columnDef}`);
	}
	await driver.exec(
		'CREATE INDEX IF NOT EXISTS idx_rooms_radio_schedule ON rooms(is_radio, status, starts_at ASC)'
	);
	// afterhour.quest (EPSILON-924): off by default, enabled by AFTERHOUR_QUEST=true.
	await driver.exec(`
		CREATE TABLE IF NOT EXISTS quest_awards (
		  id TEXT PRIMARY KEY,
		  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		  quest_id TEXT NOT NULL,
		  ref_id TEXT,
		  created_at TEXT NOT NULL,
		  UNIQUE (user_id, quest_id)
		);
		CREATE INDEX IF NOT EXISTS idx_quest_awards_user ON quest_awards(user_id);
		CREATE INDEX IF NOT EXISTS idx_quest_awards_created ON quest_awards(created_at);
	`);
	await driver.exec(`
		CREATE TABLE IF NOT EXISTS user_streaks (
		  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
		  current_streak INTEGER NOT NULL DEFAULT 0,
		  longest_streak INTEGER NOT NULL DEFAULT 0,
		  last_active_date TEXT,
		  updated_at TEXT NOT NULL
		);
	`);
	await driver.exec(`
		CREATE TABLE IF NOT EXISTS quest_rewards (
		  id TEXT PRIMARY KEY,
		  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		  quest_id TEXT NOT NULL,
		  sats INTEGER NOT NULL,
		  status TEXT NOT NULL DEFAULT 'disabled'
		    CHECK (status IN ('disabled', 'available', 'invoiced', 'paid', 'expired')),
		  invoice_id TEXT,
		  created_at TEXT NOT NULL,
		  updated_at TEXT NOT NULL,
		  UNIQUE (user_id, quest_id)
		);
		CREATE INDEX IF NOT EXISTS idx_quest_rewards_user ON quest_rewards(user_id);
	`);
	// Privacy-safe opt-in Now Playing & Mood Ring (default off, no history table).
	const privacyAdditions = [
		'now_playing_opt_in BOOLEAN NOT NULL DEFAULT FALSE',
		'mood_ring_opt_in BOOLEAN NOT NULL DEFAULT FALSE',
		'mood_ring_tone TEXT',
		'now_playing_track_id TEXT',
		'now_playing_room_id TEXT',
		'now_playing_updated_at TEXT'
	];
	for (const columnDef of privacyAdditions) {
		await driver.exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS ${columnDef}`);
	}
}

function makePgDriver(pool: pg.Pool): Driver {
	const query = async <T = Record<string, unknown>>(
		sql: string,
		params: unknown[] = []
	): Promise<QueryResult<T>> => {
		const result = await pool.query(sql, params);
		return { rows: result.rows as T[], rowCount: result.rowCount ?? 0 };
	};
	return {
		query,
		async exec(sql: string): Promise<void> {
			await pool.query(sql);
		},
		async begin(): Promise<TransactionDriver> {
			const client: PoolClient = await pool.connect();
			await client.query('BEGIN');
			let finished = false;
			const txDriver: TransactionDriver = {
				async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
					const result = await client.query(sql, params);
					return { rows: result.rows as T[], rowCount: result.rowCount ?? 0 };
				},
				async exec(sql: string) {
					await client.query(sql);
				},
				async begin() {
					throw new Error('Nested transactions are not supported');
				},
				async commit() {
					if (finished) return;
					finished = true;
					await client.query('COMMIT');
					client.release();
				},
				async rollback() {
					if (finished) return;
					finished = true;
					try {
						await client.query('ROLLBACK');
					} finally {
						client.release();
					}
				},
				async end() {
					await txDriver.rollback();
				}
			};
			return txDriver;
		},
		async end(): Promise<void> {
			await pool.end();
		}
	};
}

export function isTestDatabaseUrl(url: string | undefined): boolean {
	return Boolean(url && url.startsWith('memory://'));
}

function makePgliteDriver(pglite: {
	query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[]; affectedRows?: number }>;
	exec: (sql: string) => Promise<unknown>;
	close: () => Promise<void>;
}): Driver {
	const query = async <T = Record<string, unknown>>(
		sql: string,
		params: unknown[] = []
	): Promise<QueryResult<T>> => {
		const result = await pglite.query(sql, params);
		return {
			rows: result.rows as T[],
			rowCount: result.affectedRows ?? result.rows.length
		};
	};
	const driver: Driver = {
		query,
		async exec(sql: string): Promise<void> {
			await pglite.exec(sql);
		},
		async begin(): Promise<TransactionDriver> {
			await pglite.exec('BEGIN');
			let finished = false;
			const txDriver: TransactionDriver = {
				query,
				async exec(sql: string) {
					await pglite.exec(sql);
				},
				async begin() {
					throw new Error('Nested transactions are not supported');
				},
				async commit() {
					if (finished) return;
					finished = true;
					await pglite.exec('COMMIT');
				},
				async rollback() {
					if (finished) return;
					finished = true;
					await pglite.exec('ROLLBACK');
				},
				async end() {
					await txDriver.rollback();
				}
			};
			return txDriver;
		},
		async end(): Promise<void> {
			await pglite.close();
		}
	};
	return driver;
}

export function createDbFromDriver(driver: Driver): Db {
	const ready = initializeSchema(driver);
	// Surface initialization failures on first query rather than as unhandled rejections.
	ready.catch(() => undefined);
	return wrapDriver(driver, ready);
}

export async function createTestDb(): Promise<Db> {
	const { PGlite } = await import('@electric-sql/pglite');
	const pglite = new PGlite();
	return createDbFromDriver(makePgliteDriver(pglite));
}

/** Kept as an alias for older test imports. */
export async function createDb(_filename = ':memory:'): Promise<Db> {
	return createTestDb();
}

export async function createPgDb(connectionString: string): Promise<Db> {
	const local = /localhost|127\.0\.0\.1/.test(connectionString);
	const sslDisabled = /[?&]sslmode=disable/.test(connectionString);
	const pool = new pg.Pool({
		connectionString,
		ssl: local || sslDisabled ? undefined : { rejectUnauthorized: false },
		max: 10
	});
	return createDbFromDriver(makePgDriver(pool));
}

let singleton: Db | null = null;
let singletonPromise: Promise<Db> | null = null;

export async function getDb(): Promise<Db> {
	if (singleton) return singleton;
	const url = process.env.DATABASE_URL?.trim();
	if (!url) {
		throw new Error('DATABASE_URL is required (Postgres connection string)');
	}
	if (!singletonPromise) {
		singletonPromise = (url.startsWith('memory://') ? createTestDb() : createPgDb(url)).then(
			(db) => {
				singleton = db;
				return db;
			}
		);
	}
	return singletonPromise;
}

export async function closeDb(): Promise<void> {
	if (singletonPromise) {
		try {
			const db = await singletonPromise;
			await db.close();
		} catch {
			// ignore close errors during shutdown
		}
	}
	singleton = null;
	singletonPromise = null;
}

export type { Driver as DbDriver, TransactionDriver };
