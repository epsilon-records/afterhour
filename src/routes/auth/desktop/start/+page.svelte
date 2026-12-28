<script lang="ts">
	import { t, type Locale } from '$lib/i18n';

	let { data } = $props();
	const locale = $derived<Locale>((data as { locale?: Locale }).locale ?? 'en');
	const handle = $derived(data.account.handle);
</script>

<main class="ah-page" style="max-width:560px">
	<h1 class="ah-title" style="font-size:22px">{t(locale, 'desktopSignIn.title')}</h1>
	<div class="ah-panel" style="margin-top:12px">
		<p class="ah-about" style="margin:0">
			{t(locale, 'desktopSignIn.account')}
			<strong style="overflow-wrap:anywhere">{data.account.display_name} (@{handle})</strong>
		</p>
		<p class="ah-about" style="margin:0" id="desktop-sign-in-warning">
			{t(locale, 'desktopSignIn.warning')}
		</p>
		<form method="POST" action="/auth/desktop/confirm" class="ah-form" style="margin:0">
			<input type="hidden" name="account" value={data.account.id} />
			<input type="hidden" name="code_challenge" value={data.request.challenge} />
			<input type="hidden" name="code_challenge_method" value="S256" />
			<input type="hidden" name="state" value={data.request.state} />
			<div style="display:flex;gap:10px;flex-wrap:wrap">
				<button
					class="ah-btn"
					type="submit"
					name="decision"
					value="confirm"
					aria-describedby="desktop-sign-in-warning"
					>{t(locale, 'desktopSignIn.confirm', { handle })}</button
				>
				<button class="ah-btn ghost" type="submit" name="decision" value="cancel"
					>{t(locale, 'desktopSignIn.cancel')}</button
				>
			</div>
		</form>
		<p class="ah-about" style="margin:0">{t(locale, 'desktopSignIn.otherAccount')}</p>
	</div>
</main>
