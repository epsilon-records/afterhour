<script lang="ts">
	import type { Presence } from '$lib/presence';

	interface Props {
		/** Null means unknown to this viewer (for example an unrevealed Blind Hour author). */
		presence?: Presence | null;
		/** Show only the dot; the label stays available to screen readers and as a tooltip. */
		compact?: boolean;
	}
	let { presence, compact = false }: Props = $props();
	const label = $derived(presence === 'online' ? 'Online' : 'Offline');
</script>

{#if presence}
	<span class={`ah-presence ${presence}`} title={label}
		><span class="dot" aria-hidden="true"></span><span class={compact ? 'ah-sr' : ''}>{label}</span
		></span
	>
{/if}
