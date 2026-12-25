<script lang="ts">
	import AgentPermissionFields from '$lib/components/AgentPermissionFields.svelte';
	import { MAX_AUTO_ACCEPT_PEOPLE } from '$lib/agentPermissions';
	import { formatDateTime } from '$lib/format';
	import { t, type Locale, type MessageKey } from '$lib/i18n';
	import type { AutoAcceptSetting } from '$lib/server/friendAutoAccept';
	import type { OwnedAgent, PermissionEventView } from '$lib/server/agentPermissions';

	interface Props {
		agents: OwnedAgent[];
		events: PermissionEventView[];
		autoAccept: AutoAcceptSetting;
		locale: Locale;
		saved: boolean;
		error?: string;
	}

	let { agents, events, autoAccept, locale, saved, error }: Props = $props();

	function describe(event: PermissionEventView): string {
		return t(locale, `agentAccess.event.${event.action ?? event.event}` as MessageKey, {
			agent: event.agent_handle,
			permission: t(locale, `agentAccess.${event.permission}`),
			target: event.target_handle
				? `@${event.target_handle}`
				: t(locale, 'agentAccess.deletedAccount')
		});
	}
</script>

<section class="ah-panel" id="agents" style="margin-top:14px">
	<div class="ah-h">{t(locale, 'agentAccess.title')}</div>
	{#if error}<div class="ah-error" role="alert">{error}</div>{/if}
	{#if saved}<div class="ah-success" role="status">{t(locale, 'agentAccess.saved')}</div>{/if}
	{#each agents as agent (agent.handle)}
		<form class="ah-form" method="POST" action="?/saveAgentPermissions#agents">
			<div class="ah-name">
				{agent.display_name} <span class="ah-handle">@{agent.handle}</span>
				{#if agent.suspended}
					<span class="ah-badge">{t(locale, 'agentAccess.suspended')}</span>
				{/if}
			</div>
			<input type="hidden" name="agent" value={agent.handle} />
			<AgentPermissionFields {locale} granted={agent.permissions} />
			<button class="ah-btn sm" type="submit" style="align-self:flex-start">
				{t(locale, 'agentAccess.save', { handle: agent.handle })}
			</button>
		</form>
	{:else}
		<p class="ah-empty" style="margin:0">{t(locale, 'agentAccess.none')}</p>
	{/each}

	<div class="ah-h">{t(locale, 'autoAccept.title')}</div>
	<form class="ah-form" method="POST" action="?/saveAutoAccept#agents">
		<label style="flex-direction:row;align-items:flex-start;gap:8px;cursor:pointer">
			<input
				type="checkbox"
				name="enabled"
				checked={autoAccept.enabled}
				autocomplete="off"
				style="width:auto"
			/>
			<span>
				{t(locale, 'autoAccept.enable')}
				<span class="hint" style="display:block">{t(locale, 'autoAccept.enableHint')}</span>
			</span>
		</label>
		<label>
			{t(locale, 'autoAccept.handles')}
			<span class="hint">
				{t(locale, 'autoAccept.handlesHint', { max: MAX_AUTO_ACCEPT_PEOPLE })}
			</span>
			<textarea name="handles" autocomplete="off">{autoAccept.handles.join(', ')}</textarea>
		</label>
		<button class="ah-btn sm" type="submit" style="align-self:flex-start">
			{t(locale, 'autoAccept.save')}
		</button>
	</form>

	{#if events.length}
		<div class="ah-h">{t(locale, 'agentAccess.activity')}</div>
		<ul class="ah-empty" style="margin:0;padding-left:16px">
			{#each events as event (event.id)}
				<li>
					{describe(event)} ·
					<time datetime={event.created_at}>{formatDateTime(event.created_at, locale)}</time>
				</li>
			{/each}
		</ul>
	{/if}
</section>
