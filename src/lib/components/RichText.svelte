<script lang="ts">
	import { parseBlink } from '$lib/richText';

	let { text = '' }: { text?: string | null } = $props();
	const segments = $derived(parseBlink(text));
</script>

{#each segments as segment, index (index)}{#if segment.type === 'blink'}<span class="ah-blink"
			>{segment.text}</span
		>{:else}{segment.text}{/if}{/each}
