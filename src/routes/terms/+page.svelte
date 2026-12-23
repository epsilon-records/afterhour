<script lang="ts">
	import { t, type Locale } from '$lib/i18n';

	let { data } = $props();
	const locale = $derived<Locale>((data as { locale?: Locale }).locale ?? 'en');
</script>

<main class="ah-page ah-legal">
	{#if locale !== 'en'}
		<div class="ah-panel" role="note" style="margin-bottom:12px">
			<p style="margin:0;font-size:13px">{t(locale, 'legal.reviewNotice')}</p>
		</div>
	{/if}
	<article class="ah-panel ah-prose">
		<!-- eslint-disable-next-line svelte/no-at-html-tags -- trusted local legal Markdown, escaped by renderMarkdown -->
		{@html data.html}
	</article>
</main>
