<script lang="ts">
	import { localizePath, t, type Locale } from '$lib/i18n';

	let { data } = $props();
	const locale = $derived<Locale>((data as { locale?: Locale }).locale ?? 'en');
	const href = (p: string) => localizePath(p, locale);
</script>

<main class="ah-page" style="max-width:820px">
	<div class="ah-panel ah-prose">
		<h1>{t(locale, 'contact.title')}</h1>
		<p>
			{t(locale, 'contact.operatorPrefix')} <strong>Epsilon Records</strong>{t(
				locale,
				'contact.operatorSuffix'
			)}
		</p>
		<p>
			{t(locale, 'contact.emailPrefix')}
			<a href="mailto:hello@epsilonrecords.com">hello@epsilonrecords.com</a>
			{t(locale, 'contact.emailSuffix')}
		</p>
		<h2>{t(locale, 'contact.linksHeading')}</h2>
		<ul>
			<li><a href={href('/terms')}>{t(locale, 'contact.linkTerms')}</a></li>
			<li><a href={href('/privacy')}>{t(locale, 'contact.linkPrivacy')}</a></li>
			<li><a href={href('/status')}>{t(locale, 'contact.linkStatus')}</a></li>
			<li><a href={href('/agents')}>{t(locale, 'contact.linkAgents')}</a></li>
		</ul>
		<p class="ah-empty">{t(locale, 'contact.note')}</p>
	</div>
</main>
