<script lang="ts">
	import { page } from '$app/state';
	import { localizePath, t, type Locale } from '$lib/i18n';

	const locale = $derived<Locale>((page.data.locale as Locale | undefined) ?? 'en');
</script>

<svelte:head>
	<title>{page.status} {page.error?.message ?? t(locale, 'error.label')} · Afterhour</title>
	<meta
		name="description"
		content={`Afterhour error page: ${page.status} ${page.error?.message ?? t(locale, 'error.generic')}.`}
	/>
	<meta name="robots" content="noindex, nofollow" />
</svelte:head>

<main class="ah-page" style="max-width:720px;margin:48px auto;padding:0 16px">
	<div class="ah-panel">
		<h1 style="font-family:Georgia,serif;color:#f8f5e9;margin-top:0">
			{page.status} — {page.error?.message ?? t(locale, 'error.generic')}
		</h1>
		<p class="ah-prose">{t(locale, 'error.hint')}</p>
		<a class="ah-btn" href={localizePath('/', locale)}>{t(locale, 'error.backHome')}</a>
	</div>
</main>
