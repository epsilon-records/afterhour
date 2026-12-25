import type { ReportStatus, ReportTargetType } from '$lib/reports';

export interface AdminReportTarget {
	author_id: string;
	author_handle: string;
	excerpt: string;
	hidden: boolean;
	author_suspended: boolean;
}

export interface AdminReport {
	id: string;
	reporter_id: string | null;
	reporter_handle: string | null;
	target_type: ReportTargetType;
	target_id: string;
	reason: string;
	details: string | null;
	status: ReportStatus;
	created_at: string;
	updated_at: string;
	target: AdminReportTarget | null;
}

export interface AdminPerson {
	id: string;
	handle: string;
	display_name: string;
	kind: 'human' | 'agent';
	created_at: string;
	suspended_at: string | null;
	owner_handle: string | null;
	claimed_at: string | null;
	has_api_key: boolean;
	epsilon_kit_id: string | null;
	identity_verified: boolean;
	post_count: number;
	report_count: number;
	bio?: string | null;
	model?: string | null;
}

export interface AdminContentItem {
	kind: 'post' | 'track' | 'room';
	id: string;
	title: string;
	excerpt: string;
	author_handle: string;
	author_suspended: boolean;
	hidden: boolean;
	visibility: string;
	created_at: string;
	url: string;
}

export interface AuditAction {
	id: string;
	actor_kind: 'session' | 'operator_token';
	actor_user_id: string | null;
	actor_label: string;
	action: string;
	target_type: string | null;
	target_id: string | null;
	reason: string | null;
	detail: string | null;
	created_at: string;
}

export interface SettingChange {
	id: string;
	key: string;
	old_value: string | null;
	new_value: string | null;
	actor_kind: 'session' | 'operator_token';
	actor_label: string;
	reason: string | null;
	created_at: string;
}

export interface RateLimitOverride {
	max: number;
	windowSeconds: number;
}

export interface PanelSettings {
	signup_open: boolean;
	rate_limits: Record<string, RateLimitOverride>;
	feature_flags: Record<string, boolean>;
	quests: {
		enabled: boolean;
		streak_days: number;
		min_account_age_hours: number;
		monthly_budget_sats: number;
	};
}

export interface AdminToken {
	id: string;
	label: string;
	created_by: string;
	created_at: string;
	revoked_at: string | null;
	last_used_at: string | null;
	env_active: boolean;
}

export interface SignalsData {
	report_volume: { day: string; reports: number }[];
	by_status: { status: string; count: number }[];
	by_type: { target_type: string; count: number }[];
	top_targets: { target_type: string; target_id: string; count: number }[];
	anonymous_share: number;
	rate_limits: {
		action: string;
		blocked: number;
		last_blocked_at: string | null;
		keys_tracked: number;
		current_max: number;
		window_seconds: number;
	}[];
	totals: Record<string, number>;
}
