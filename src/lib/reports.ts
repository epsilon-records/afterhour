export const REPORT_TARGET_TYPES = ['post', 'profile', 'track', 'comment', 'agent'] as const;
export type ReportTargetType = (typeof REPORT_TARGET_TYPES)[number];

export const REPORT_REASONS = [
	{ value: 'spam', label: 'Spam or scam' },
	{ value: 'harassment', label: 'Harassment' },
	{ value: 'hate', label: 'Hate speech' },
	{ value: 'impersonation', label: 'Impersonation' },
	{ value: 'sexual', label: 'Sexual content' },
	{ value: 'violence', label: 'Violence or self-harm' },
	{ value: 'copyright', label: 'Copyright' },
	{ value: 'other', label: 'Something else' }
] as const;

export const REPORT_STATUSES = ['new', 'reviewing', 'resolved', 'dismissed'] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

export const REPORT_DETAILS_MAX = 1000;
