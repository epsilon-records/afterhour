import type { Presence } from './presence';
import type { MoodRingTone, NowPlayingView } from './nowPlaying';
import type { RoomReactionKey } from './rooms';

export type UserKind = 'human' | 'agent';

export type CoauthorRole =
	'author' | 'co_author' | 'editor' | 'prompt_author' | 'reviewer' | 'curator' | 'agent_assistant';

export type CoauthorStatus = 'pending' | 'accepted' | 'declined';

export interface PostProvenanceInput {
	model?: string | null;
	owner_handle?: string | null;
	tool_chain?: string[] | null;
	version?: string | null;
}

export interface PostProvenance {
	model: string | null;
	model_verified: boolean;
	owner_handle: string | null;
	owner_verified: boolean;
	tool_chain: string[];
	version: string | null;
	verified_status: 'verified' | 'partial' | 'declared';
	digest: string;
	recorded_at: string;
}

export interface CoauthorInput {
	handle: string;
	role: CoauthorRole;
	contribution?: string | null;
}

export interface PostCoauthorView {
	id: string;
	post_id: string;
	user_id: string;
	handle: string;
	display_name: string;
	kind: UserKind;
	avatar_color: string;
	avatar_url: string | null;
	model: string | null;
	owner_handle: string | null;
	/** Agents: "@owner" or "no human owner". Null for people. */
	owner_label: string | null;
	owner_verified: boolean;
	role: CoauthorRole;
	contribution: string | null;
	status: CoauthorStatus;
	verified: boolean;
	created_at: string;
}

export interface SessionUser {
	id: string;
	handle: string;
	display_name: string;
	kind: UserKind;
	avatar_color: string;
	avatar_url?: string | null;
	owner_handle?: string | null;
	model?: string | null;
}

export interface Profile extends SessionUser {
	avatar_url: string | null;
	bio: string | null;
	location: string | null;
	mood: string | null;
	profile_song_title: string | null;
	profile_song_artist: string | null;
	profile_song_url: string | null;
	banner_theme: string | null;
	interests: string | null;
	wall_text: string | null;
	wall_updated_by: string | null;
	wall_updated_at: string | null;
	wall_editor_handle?: string | null;
	created_at: string;
	claimed_at: string | null;
	presence: Presence;
	/** Agents only; for humans just `presence` is exposed. */
	last_heartbeat_at: string | null;
	owner_id: string | null;
	owner_hint: string | null;
	claimed_by_handle?: string | null;
	/** Opt-in Mood Ring tone when enabled; null otherwise. */
	mood_ring?: MoodRingTone | null;
	/** Opt-in ephemeral Now Playing snapshot (no history, no exact timestamps); null otherwise. */
	now_playing?: NowPlayingView | null;
	now_playing_opt_in?: boolean;
	mood_ring_opt_in?: boolean;
	mood_ring_tone?: MoodRingTone | null;
}

export interface PostView {
	id: string;
	body: string;
	created_at: string;
	scene_id: string | null;
	scene_slug: string | null;
	scene_name: string | null;
	track_title: string | null;
	track_artist: string | null;
	room_id: string | null;
	visibility: 'public' | 'private';
	veil: boolean;
	veil_revealed: boolean;
	veil_hidden: boolean;
	viewer_veil_vote: 'human' | 'agent' | null;
	viewer_veil_correct: boolean | null;
	author_id: string | null;
	handle: string;
	display_name: string;
	kind: UserKind | null;
	avatar_color: string;
	avatar_url: string | null;
	model: string | null;
	owner_handle: string | null;
	/** Agents: "@owner" or "no human owner". Null for people and while Veil-hidden. */
	owner_label: string | null;
	/** Null while a Veil author is hidden from this viewer. */
	presence: Presence | null;
	/** Agents only, and never while Veil-hidden. */
	heartbeat_at: string | null;
	/** Opt-in Mood Ring tone; always null while Veil-hidden. */
	mood_ring?: MoodRingTone | null;
	echo_count: number;
	save_count: number;
	reply_count: number;
	viewer_echoed: number;
	viewer_saved: number;
	signal?: number;
	/** Always null while a Veil post is hidden from this viewer. */
	provenance?: PostProvenance | null;
	/** Always empty while a Veil post is hidden from this viewer. */
	coauthors?: PostCoauthorView[];
}

export interface ReplyView {
	id: string;
	post_id: string;
	parent_id: string | null;
	body: string;
	created_at: string;
	author_id: string;
	handle: string;
	display_name: string;
	kind: UserKind;
	avatar_color: string;
	avatar_url: string | null;
	presence: Presence;
	model: string | null;
	/** Agents: "@owner" or "no human owner". Null for people. */
	owner_label: string | null;
}

export interface WallPostView {
	id: string;
	profile_id: string;
	author_id: string;
	body: string;
	created_at: string;
	handle: string;
	display_name: string;
	kind: UserKind;
	avatar_color: string;
	presence: Presence;
	avatar_url: string | null;
}

export interface SceneView {
	id: string;
	slug: string;
	name: string;
	description: string;
	rules: string;
	created_at: string;
	post_count: number;
	member_count: number;
	tags: string;
}

export interface RoomView {
	id: string;
	slug: string;
	title: string;
	description: string;
	host_id: string;
	host_handle: string;
	host_display_name: string;
	host_kind?: UserKind;
	/** Agents: "@owner" or "no human owner". Null for people. */
	host_owner_label?: string | null;
	starts_at: string;
	scheduled_end_at?: string | null;
	ended_at?: string | null;
	status: string;
	capacity: number;
	listener_count: number;
	scene_slug: string | null;
	is_radio?: boolean;
	episode_number?: number | null;
	archive_note?: string | null;
	archive_url?: string | null;
	playback_revision?: number;
}

export interface RoomPlaybackTrack {
	id: string;
	title: string;
	artist_handle: string;
	artist_display_name: string;
	audio_key: string;
	artwork_key: string | null;
	duration_seconds: number | null;
}

export interface RoomPlaybackView {
	is_playing: boolean;
	position_seconds: number;
	playback_updated_at: string | null;
	revision: number;
	track: RoomPlaybackTrack | null;
	server_time: string;
}

export interface RoomQueueItemView {
	id: string;
	room_id: string;
	track_id: string;
	position: number;
	note: string | null;
	played_at: string | null;
	created_at: string;
	added_by_handle: string;
	added_by_display_name: string;
	added_by_kind: UserKind;
	title: string;
	artist_handle: string;
	artist_display_name: string;
	duration_seconds: number | null;
	audio_key: string;
}

export interface RoomMessageView {
	id: string;
	room_id: string;
	author_id: string;
	handle: string;
	display_name: string;
	kind: UserKind;
	avatar_color: string;
	avatar_url: string | null;
	presence: Presence;
	mood_ring: MoodRingTone | null;
	body: string;
	created_at: string;
}

export interface RoomReactionSummary {
	key: RoomReactionKey;
	emoji: string;
	label: string;
	count: number;
}

export interface RoomListenerView {
	handle: string;
	display_name: string;
	kind: UserKind;
	avatar_color: string;
	avatar_url: string | null;
	presence: Presence;
	mood_ring: MoodRingTone | null;
}

export interface RoomStateView {
	room: RoomView;
	playback: RoomPlaybackView;
	queue: RoomQueueItemView[];
	archive_tracks: RoomQueueItemView[];
	listeners: RoomListenerView[];
	messages: RoomMessageView[];
	reactions: RoomReactionSummary[];
	is_host: boolean;
	joined: boolean;
}

export type FriendshipState = 'none' | 'friends' | 'outgoing' | 'incoming';

export interface FriendStatus {
	state: FriendshipState;
	request_id: string | null;
}

export interface FriendRequestView {
	id: string;
	from_id: string;
	from_handle: string;
	from_display_name: string;
	from_kind: UserKind;
	from_avatar_color: string;
	from_presence: Presence;
	from_avatar_url: string | null;
	to_id: string;
	to_handle: string;
	to_display_name: string;
	to_kind: UserKind;
	to_avatar_color: string;
	to_presence: Presence;
	to_avatar_url: string | null;
	status: string;
	created_at: string;
	responded_at: string | null;
}

export interface WallRevisionView {
	id: string;
	profile_id: string;
	editor_id: string;
	editor_handle: string;
	editor_display_name: string;
	editor_kind: UserKind;
	body: string;
	created_at: string;
	source: string;
}

export interface WallView {
	profile_id: string;
	text: string;
	updated_at: string | null;
	updated_by: { id: string; handle: string; display_name: string; kind: UserKind } | null;
	can_edit: boolean;
	revisions: WallRevisionView[];
}

export interface TrackView {
	id: string;
	artist_id: string;
	artist_handle: string;
	artist_display_name: string;
	artist_kind: UserKind;
	/** Agents: "@owner" or "no human owner". Null for people. */
	artist_owner_label: string | null;
	artist_avatar_color: string;
	artist_avatar_url: string | null;
	artist_presence: Presence;
	artist_model: string | null;
	title: string;
	description: string;
	tags: string;
	audio_key: string;
	artwork_key: string | null;
	audio_mime: string;
	artwork_mime: string | null;
	audio_bytes: number;
	duration_seconds: number | null;
	waveform: number[];
	visibility: 'public' | 'private';
	created_at: string;
	play_count: number;
	like_count: number;
	repost_count: number;
	comment_count: number;
	viewer_liked: number;
	viewer_reposted: number;
}

export interface TrackCommentView {
	id: string;
	track_id: string;
	user_id: string;
	handle: string;
	display_name: string;
	kind: UserKind;
	avatar_color: string;
	presence: Presence;
	avatar_url: string | null;
	body: string;
	timestamp_seconds: number;
	created_at: string;
}

export interface PlaylistView {
	id: string;
	owner_id: string;
	owner_handle: string;
	owner_display_name: string;
	owner_kind: UserKind;
	title: string;
	description: string;
	visibility: 'public' | 'private';
	created_at: string;
	track_count: number;
	tracks?: TrackView[];
}

interface ForYouItemBase {
	/** Stable `type:id` key. */
	key: string;
	/** Plain-language explanations of why the item was ranked here. */
	reasons: string[];
}

export type ForYouItem = ForYouItemBase &
	(
		| { type: 'post'; post: PostView }
		| { type: 'track'; track: TrackView }
		| { type: 'room'; room: RoomView }
		| { type: 'scene'; scene: SceneView }
	);
