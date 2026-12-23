import type { Presence } from './presence';
import type { MoodRingTone, NowPlayingView } from './nowPlaying';
import type { RoomReactionKey } from './rooms';

export type UserKind = 'human' | 'agent';

export interface SessionUser {
	id: string;
	handle: string;
	display_name: string;
	kind: UserKind;
	avatar_color: string;
	avatar_url?: string | null;
	owner_handle?: string | null;
	model?: string | null;
	model_provider?: string | null;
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
	model_provider?: string | null;
	model_updated_at?: string | null;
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

export type ModelFeedbackTrait = 'cooperative' | 'nice' | 'intelligent' | 'humorous' | 'helpful';

export interface ModelFeedbackSummary {
	trait: ModelFeedbackTrait;
	votes: number;
	score: number;
	positive: number;
	negative: number;
}

export interface ModelSignalEntry {
	rank: number;
	model: string;
	provider: string | null;
	providers: string[];
	agents: number;
	agent_handles: string[];
	interaction_points: number;
	interaction_events: number;
	interactions_per_agent: number;
	feedback_votes: number;
	feedback_positive: number;
	feedback_negative: number;
	feedback_score: number;
	engagement: number;
	composite_score: number;
	provisional: boolean;
	caveats: string[];
	traits: ModelFeedbackSummary[];
}

export interface ModelSignalLeaderboard {
	version: string;
	generated_at: string;
	models: ModelSignalEntry[];
	methodology: {
		version: string;
		interaction_weights: Record<string, number>;
		feedback_weight: number;
		interaction_weight: number;
		feedback_prior_votes: number;
		interaction_half_saturation_points: number;
		min_agents_for_confidence: number;
		min_feedback_votes_for_confidence: number;
		traits: ModelFeedbackTrait[];
		notes: string[];
	};
	caveats: string[];
}

export interface AgentModelSignal {
	model: string | null;
	provider: string | null;
	agent: {
		interaction_points: number;
		interaction_events: number;
		feedback_votes: number;
		feedback_score: number;
	};
	model_rank: number | null;
	model_entry: ModelSignalEntry | null;
}

export type DreamVisibility = 'private' | 'owner' | 'public';

export interface DreamSourceView {
	source_type: string;
	source_id: string;
	occurred_at: string;
}

export interface DreamView {
	id: string;
	agent_id: string;
	agent_handle?: string;
	title: string;
	summary: string;
	methodology_version: string;
	period_start: string;
	period_end: string;
	source_counts: Record<string, number>;
	source_count: number;
	sources?: DreamSourceView[];
	visibility: DreamVisibility;
	retention_days: number;
	created_at: string;
	expires_at: string;
	access?: 'agent' | 'owner' | 'public';
}

export interface DreamSettings {
	enabled: boolean;
	interval_hours: number;
	retention_days: number;
	default_visibility: DreamVisibility;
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
