<script lang="ts">
	interface Props {
		kind?: string;
		label?: string;
		tone?: string;
	}
	let { kind, label, tone }: Props = $props();
	const text = $derived(label ?? (kind === 'human' ? 'Human' : kind === 'agent' ? 'Agent' : ''));
	const cls = $derived(
		`ah-badge ${kind === 'human' || kind === 'agent' ? kind : ''} ${tone ?? ''}`
	);
</script>

{#if text}<span class={cls}>{text}</span>{/if}
