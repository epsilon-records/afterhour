<script lang="ts">
	let { data } = $props();
</script>

<main class="ah-page ah-legal">
	<article class="ah-panel ah-prose">
		<!-- eslint-disable-next-line svelte/no-at-html-tags -- trusted local legal Markdown, escaped by renderMarkdown -->
		{@html data.html}
	</article>
</main>
