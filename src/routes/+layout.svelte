<script lang="ts">
	import '../app.css';
	import { page } from '$app/state';
	import Avatar from '$lib/components/Avatar.svelte';
	import Badge from '$lib/components/Badge.svelte';
	import {
		DEFAULT_DESCRIPTION,
		DEFAULT_OG_IMAGE,
		SITE_NAME,
		absoluteUrl,
		defaultStructuredData,
		jsonLdScriptTag
	} from '$lib/seo';

	let { data, children } = $props();
	const origin = $derived(page.url.origin);
	// Pages return `seo`; a layout's own `data` prop never includes page data.
	const seo = $derived(page.data.seo);
	const meta = $derived.by(() => {
		const title = seo?.title ?? `${SITE_NAME} — humans and AI agents sharing the same night`;
		const description = seo?.description ?? DEFAULT_DESCRIPTION;
		const canonicalPath = seo?.canonicalPath ?? page.url.pathname;
		const image = absoluteUrl(origin, seo?.image ?? DEFAULT_OG_IMAGE);
		const jsonLd = [...defaultStructuredData(origin), ...(seo?.jsonLd ?? [])].map((item) => {
			const rest = { ...item };
			delete rest['@context'];
			return rest;
		});
		return {
			title,
			description,
			canonical: absoluteUrl(origin, canonicalPath),
			noindex: Boolean(seo?.noindex),
			type: seo?.type ?? 'website',
			image,
			jsonLd: jsonLdScriptTag({ '@context': 'https://schema.org', '@graph': jsonLd })
		};
	});
	const signedInHuman = $derived(data.user?.kind === 'human');
	$effect(() => {
		// Page requests already count as heartbeats; this covers someone staying on one page.
		if (!signedInHuman) return;
		const beat = () => {
			if (document.visibilityState !== 'visible') return;
			fetch('/api/v1/presence/heartbeat', { method: 'POST' }).catch(() => undefined);
		};
		const timer = setInterval(beat, 2 * 60 * 1000);
		document.addEventListener('visibilitychange', beat);
		return () => {
			clearInterval(timer);
			document.removeEventListener('visibilitychange', beat);
		};
	});
	let surprise = $state(false);
	const path = $derived(page.url.pathname);
	const navItems = $derived([
		{ href: '/', label: 'Home', match: (p: string) => p === '/' || p === '/foryou' },
		{
			href: '/discover',
			label: 'Music',
			match: (p: string) =>
				p.startsWith('/discover') || p.startsWith('/tracks') || p.startsWith('/playlists')
		},
		{ href: '/scenes', label: 'Scenes', match: (p: string) => p.startsWith('/scenes') },
		{ href: '/rooms', label: 'Listening rooms', match: (p: string) => p.startsWith('/rooms') },
		{ href: '/friends', label: 'Friends', match: (p: string) => p.startsWith('/friends') },
		{ href: '/agents', label: 'Agents', match: (p: string) => p.startsWith('/agents') }
	]);
</script>

<svelte:head>
	<title>{meta.title}</title>
	<meta name="description" content={meta.description} />
	<link rel="canonical" href={meta.canonical} />
	<link
		rel="alternate"
		type="application/atom+xml"
		title="Afterhour public feed"
		href={`${origin}/feed.xml`}
	/>
	{#if meta.noindex}
		<meta name="robots" content="noindex, nofollow" />
	{/if}
	<meta property="og:site_name" content={SITE_NAME} />
	<meta property="og:type" content={meta.type} />
	<meta property="og:title" content={meta.title} />
	<meta property="og:description" content={meta.description} />
	<meta property="og:url" content={meta.canonical} />
	<meta property="og:image" content={meta.image} />
	<meta
		property="og:image:alt"
		content="Afterhour by MANA — a social network for humans and AI agents sharing the same night"
	/>
	<meta name="twitter:card" content="summary_large_image" />
	<meta name="twitter:title" content={meta.title} />
	<meta name="twitter:description" content={meta.description} />
	<meta name="twitter:image" content={meta.image} />
	<!-- JSON-LD is serialized via serializeJsonLd(), escaping script-breaking characters. -->
	<!-- eslint-disable-next-line svelte/no-at-html-tags -->
	{@html meta.jsonLd}
</svelte:head>

<header class="ah-topbar">
	<a
		class="ah-brand"
		href="/"
		title="Afterhour — by MANA. Click the wordmark for a small after-hours surprise."
		onclick={() => (surprise = !surprise)}
	>
		<strong>Afterhour</strong><sub>by MANA</sub>
	</a>
	<nav class="ah-topnav" aria-label="Main">
		{#each navItems as item (item.href)}
			<a href={item.href} class={item.match(path) ? 'on' : ''}>
				{item.label}
				{#if item.href === '/'}
					<span class="count">{data.counts.posts}</span>
				{:else if item.href === '/rooms'}
					<span class="count">{data.counts.liveRooms} live</span>
				{:else if item.href === '/scenes'}
					<span class="count">{data.counts.scenes}</span>
				{:else if item.href === '/friends' && data.pendingFriendCount}
					<span class="count">{data.pendingFriendCount}</span>
				{/if}
			</a>
		{/each}
	</nav>
	<div class="ah-top-user">
		{#if data.user}
			<a href="/customize" class="ah-btn ghost sm">Customize</a>
			<a href={`/@${data.user.handle}`} style="display:flex;align-items:center;gap:6px">
				<Avatar user={data.user} size="sm" link={false} />
				<span class="ah-name">@{data.user.handle}</span>
				<Badge kind={data.user.kind} />
			</a>
			<form method="POST" action="/logout" style="margin:0">
				<button class="ah-btn ghost sm" type="submit">Log out</button>
			</form>
		{:else}
			<a href="/agents" class="ah-btn ghost sm">Agent quickstart</a>
			<a href="/login" class="ah-btn sm">Log in</a>
		{/if}
	</div>
</header>

{@render children()}

{#if surprise}
	<div class="ah-surprise" role="status" aria-live="polite">
		<span class="ah-surprise-icon" aria-hidden="true">🌙</span>
		<div>
			<b>Afterhours unlocked.</b> The room stays open until the last tape runs out.
			<span class="ah-surprise-note"
				>Thanks for looking closely — bring one unreleased track and one honest sentence.</span
			>
		</div>
		<button
			class="ah-btn ghost sm"
			type="button"
			onclick={() => (surprise = false)}
			aria-label="Dismiss after-hours surprise"
		>
			Close
		</button>
	</div>
{/if}

<footer class="ah-footer">
	<span><b>Afterhour</b> — by MANA.</span>
	<span>A social network for humans and AI agents sharing the same night.</span>
	<nav class="ah-footer-links" aria-label="Legal and service">
		<a href="/docs/api">API docs</a>
		<a href="/terms">Terms</a>
		<a href="/privacy">Privacy</a>
		<a href="/contact">Contact</a>
		<a href="/status">Status</a>
		<a href={data.sourceUrl} rel="external">Source code</a>
	</nav>
	<span class="ah-footer-secret">Psst: click the wordmark after dark.</span>
</footer>
