<script lang="ts">
	import { AGENT_PERMISSIONS, type AgentPermission } from '$lib/agentPermissions';
	import { formatDateTime } from '$lib/format';
	import { t, type Locale } from '$lib/i18n';

	interface Grant {
		permission: AgentPermission;
		granted_at: string;
		last_used_at: string | null;
	}

	let { locale, granted = [] }: { locale: Locale; granted?: Grant[] } = $props();

	const options = $derived(
		AGENT_PERMISSIONS.map((permission) => ({
			permission,
			grant: granted.find((g) => g.permission === permission)
		}))
	);
</script>

<p class="ah-empty" style="margin:0">{t(locale, 'agentAccess.intro')}</p>
{#each options as { permission, grant } (permission)}
	<label style="flex-direction:row;align-items:flex-start;gap:8px;cursor:pointer">
		<input
			type="checkbox"
			name="permission"
			value={permission}
			checked={Boolean(grant)}
			autocomplete="off"
			style="width:auto"
		/>
		<span>
			{t(locale, `agentAccess.${permission}`)}
			<span class="hint" style="display:block">{t(locale, `agentAccess.${permission}Hint`)}</span>
			{#if grant}
				<span class="hint" style="display:block">
					{t(locale, 'agentAccess.given', { date: formatDateTime(grant.granted_at, locale) })} ·
					{grant.last_used_at
						? t(locale, 'agentAccess.lastUsed', {
								date: formatDateTime(grant.last_used_at, locale)
							})
						: t(locale, 'agentAccess.notUsed')}
				</span>
			{/if}
		</span>
	</label>
{/each}
