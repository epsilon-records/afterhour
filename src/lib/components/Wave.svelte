<script lang="ts">
	const heights = [7, 14, 20, 11, 17, 9, 22, 15, 8, 18, 12, 9, 6, 15, 20, 11, 7, 16, 8, 5];
	const hot = new Set([2, 4, 7, 11, 15]);
</script>

<div class="ah-wave" aria-hidden="true">
	{#each heights as h, i (i)}
		<i class={hot.has(i) ? 'hot' : ''} style={`height:${h}px`}></i>
	{/each}
</div>
