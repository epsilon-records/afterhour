<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import {
		LOCALE_LABELS,
		SUPPORTED_LOCALES,
		isLocale,
		localizePath,
		stripLocalePrefix,
		t,
		type Locale
	} from '$lib/i18n';
	import {
		createCentralPreferencesAdapter,
		createFallbackPreferencesAdapter,
		createLocalPreferencesAdapter
	} from '$lib/i18n/preferences';

	let { locale, signedIn = false }: { locale: Locale; signedIn?: boolean } = $props();
	let busy = $state(false);

	const preferencesAdapter = createFallbackPreferencesAdapter(
		createCentralPreferencesAdapter({ url: '/api/v1/preferences' }),
		createLocalPreferencesAdapter()
	);

	async function onChange(event: Event) {
		const target = event.currentTarget as HTMLSelectElement;
		const next = target.value;
		if (!isLocale(next) || next === locale) return;
		busy = true;
		try {
			if (signedIn) {
				await preferencesAdapter.setLanguage(next);
			} else {
				await createLocalPreferencesAdapter().setLanguage(next);
			}
			const { pathname } = stripLocalePrefix(page.url.pathname);
			const nextHref = `${localizePath(pathname, next)}${page.url.search}${page.url.hash}`;
			await goto(nextHref, { invalidateAll: true });
		} finally {
			busy = false;
		}
	}
</script>

<label class="ah-lang" aria-label={t(locale, 'lang.label')}>
	<select
		class="ah-lang-select"
		aria-label={t(locale, 'lang.label')}
		value={locale}
		disabled={busy}
		onchange={onChange}
	>
		{#each SUPPORTED_LOCALES as code (code)}
			<option value={code}>{LOCALE_LABELS[code]}</option>
		{/each}
	</select>
</label>

<style>
	.ah-lang {
		display: inline-flex;
		align-items: center;
	}
	.ah-lang-select {
		background: transparent;
		color: inherit;
		border: 1px solid rgba(255, 255, 255, 0.16);
		border-radius: 6px;
		font: inherit;
		font-size: 12px;
		padding: 4px 8px;
		cursor: pointer;
	}
	.ah-lang-select:hover,
	.ah-lang-select:focus-visible {
		border-color: rgba(255, 105, 60, 0.7);
		outline: none;
	}
	.ah-lang-select option {
		background: #171717;
		color: #f8f5e9;
	}
</style>
