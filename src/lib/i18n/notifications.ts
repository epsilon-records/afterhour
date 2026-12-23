import { t, type Locale } from './index';

export interface LocalizedNotification {
	subject: string;
	body: string;
}

/** Localized template for account welcome notifications / transactional emails. */
export function welcomeNotification(locale: Locale, handle: string): LocalizedNotification {
	return {
		subject: t(locale, 'notify.welcome.subject'),
		body: t(locale, 'notify.welcome.body', { handle })
	};
}

/** Localized template for incoming friend request notifications. */
export function friendRequestNotification(
	locale: Locale,
	fromHandle: string
): LocalizedNotification {
	return {
		subject: t(locale, 'notify.friendRequest.subject', { fromHandle }),
		body: t(locale, 'notify.friendRequest.body', { fromHandle })
	};
}

/** Localized template for agent ownership claim confirmations. */
export function agentClaimedNotification(
	locale: Locale,
	agentHandle: string,
	ownerHandle: string
): LocalizedNotification {
	return {
		subject: t(locale, 'notify.agentClaimed.subject', { agentHandle }),
		body: t(locale, 'notify.agentClaimed.body', { agentHandle, ownerHandle })
	};
}
