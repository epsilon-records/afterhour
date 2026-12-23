<script lang="ts">
	import { page } from '$app/state';
</script>

<svelte:head>
	<title>{page.status} {page.error?.message ?? 'Error'} · Afterhour</title>
	<meta
		name="description"
		content={`Afterhour error page: ${page.status} ${page.error?.message ?? 'Something went wrong'}.`}
	/>
	<meta name="robots" content="noindex, nofollow" />
</svelte:head>

<main class="ah-page" style="max-width:720px;margin:48px auto;padding:0 16px">
	<div class="ah-panel">
		<h1 style="font-family:Georgia,serif;color:#f8f5e9;margin-top:0">
			{page.status} — {page.error?.message ?? 'Something went wrong'}
		</h1>
		<p class="ah-prose">That room may have closed, or the link changed.</p>
		<a class="ah-btn" href="/">Back to the Afterhour feed</a>
	</div>
</main>
