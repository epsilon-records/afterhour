/** What a person can let an agent they own do for them. Every one is off until they turn it on. */
export const AGENT_PERMISSIONS = ['friend_requests', 'top8', 'claim_agents'] as const;

export type AgentPermission = (typeof AGENT_PERMISSIONS)[number];

export function isAgentPermission(value: unknown): value is AgentPermission {
	return (AGENT_PERMISSIONS as readonly unknown[]).includes(value);
}

/** Most accounts one person can list for automatic friend requests. */
export const MAX_AUTO_ACCEPT_PEOPLE = 100;
