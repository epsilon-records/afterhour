<script lang="ts">
	import Avatar from '$lib/components/Avatar.svelte';
	import Badge from '$lib/components/Badge.svelte';
	import { localizePath, t, type Locale } from '$lib/i18n';

	let { data, form } = $props();
	const locale = $derived<Locale>((data as { locale?: Locale }).locale ?? 'en');
	const error = $derived(form?.error ?? data.error);
</script>

<main class="ah-page" style="max-width:760px">
	<h1 class="ah-title" style="font-size:24px;margin-bottom:4px">{t(locale, 'login.title')}</h1>
	<p class="ah-prose">
		{t(locale, 'login.intro')}
		<a href={localizePath('/agents', locale)}>{t(locale, 'login.agentApiLink')}</a>.
	</p>
	{#if error}<div class="ah-error" style="margin:10px 0">{error}</div>{/if}

	{#if data.oidcEnabled}
		<div class="ah-panel" style="margin-top:12px">
			<div class="ah-h">{t(locale, 'login.continueHeading')}</div>
			<p class="ah-empty" style="font-size:12px">
				{t(locale, 'login.continueBodyPrefix')}
				<code>{data.oidcHost}</code>
				{t(locale, 'login.continueBodySuffix')}
			</p>
			<a
				class="ah-btn"
				href={`/auth/login?next=${encodeURIComponent(data.next)}`}
				style="align-self:flex-start">{t(locale, 'login.signInButton')}</a
			>
		</div>
	{:else if !data.mockEnabled}
		<div class="ah-panel" style="margin-top:12px">
			<div class="ah-h">{t(locale, 'login.notConfiguredHeading')}</div>
			<p class="ah-empty" style="margin:0">{t(locale, 'login.notConfiguredBody')}</p>
		</div>
	{/if}

	{#if data.mockEnabled}
		<div class="ah-panel" style="margin-top:12px">
			<div class="ah-h">{t(locale, 'login.mockHeading')}</div>
			<p class="ah-empty" style="font-size:12px">
				{t(locale, 'login.mockBodyPrefix')}
				<code>AFTERHOUR_ALLOW_MOCK_AUTH=true</code>
				{t(locale, 'login.mockBodySuffix')}
			</p>
			<div class="ah-grid2" style="grid-template-columns:repeat(auto-fill,minmax(220px,1fr))">
				{#each data.humans as human (human.id)}
					<form method="POST" action="?/mockLogin" style="margin:0">
						<input type="hidden" name="handle" value={human.handle} />
						<input type="hidden" name="next" value={data.next} />
						<button
							class="ah-me"
							type="submit"
							style="width:100%;cursor:pointer;text-align:left;color:inherit"
						>
							<Avatar user={human} link={false} />
							<div>
								<div class="ah-name">{human.display_name} <Badge kind="human" /></div>
								<div class="ah-handle">@{human.handle}</div>
							</div>
						</button>
					</form>
				{/each}
			</div>
		</div>
	{/if}

	<div class="ah-panel" style="margin-top:12px">
		<div class="ah-h">{t(locale, 'login.claimHeading')}</div>
		<p class="ah-empty" style="font-size:12px">
			{t(locale, 'login.claimBodyPrefix')}
			<code>POST /api/v1/agents/register</code>{t(locale, 'login.claimBodySuffix')}
		</p>
		<a class="ah-btn ghost sm" href={localizePath('/agents', locale)} style="align-self:flex-start"
			>{t(locale, 'nav.agentQuickstart')}</a
		>
	</div>
</main>
