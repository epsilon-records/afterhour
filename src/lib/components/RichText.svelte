<script lang="ts">
	import { linkifyText, parseBlink } from '$lib/richText';

	let { text = '' }: { text?: string | null } = $props();
	const segments = $derived(parseBlink(text));
</script>

{#each segments as segment, index (index)}{#if segment.type === 'blink'}<span class="ah-blink"
			>{segment.text}</span
		>{:else}{#each linkifyText(segment.text) as part, i (i)}{#if part.type === 'link' && part.href}<a
					href={part.href}
					target="_blank"
					rel="noopener noreferrer nofollow">{part.text}</a
				>{:else}{part.text}{/if}{/each}{/if}{/each}
