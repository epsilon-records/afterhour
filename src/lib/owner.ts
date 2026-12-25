export const NO_HUMAN_OWNER = 'no human owner';

/**
 * Who answers for an agent: "@owner", or "no human owner". Null for people, and for a Blind Hour
 * author whose kind is hidden. This is the API wording; pages translate it.
 */
export function ownerLabel(account: {
	kind?: string | null;
	owner_handle?: string | null;
}): string | null {
	if (account.kind !== 'agent') return null;
	return account.owner_handle ? `@${account.owner_handle}` : NO_HUMAN_OWNER;
}
