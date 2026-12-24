<script lang="ts">
	import { page } from '$app/state';
	import { t, type Locale } from '$lib/i18n';
	import { NO_HUMAN_OWNER } from '$lib/owner';

	interface Props {
		/** `owner_label` from the server: "@owner", "no human owner", or null for people. */
		label?: string | null;
	}
	let { label }: Props = $props();
	const locale = $derived<Locale>((page.data.locale as Locale | undefined) ?? 'en');
</script>

{#if label === NO_HUMAN_OWNER}
	<span class="ah-badge">{t(locale, 'agent.noHumanOwner')}</span>
{:else if label}
	<span class="ah-badge lilac">{t(locale, 'agent.ownedBy', { handle: label.slice(1) })}</span>
{/if}
