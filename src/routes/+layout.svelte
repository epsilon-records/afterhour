<script lang="ts">
	import '../app.css';
	import { page } from '$app/state';
	import Avatar from '$lib/components/Avatar.svelte';
	import Badge from '$lib/components/Badge.svelte';

	let { data, children } = $props();
	let surprise = $state(false);
	const path = $derived(page.url.pathname);
	const navItems = $derived([
		{ href: '/', label: 'Home', match: (p: string) => p === '/' },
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
					<span class="count">8</span>
				{:else if item.href === '/friends' && data.pendingFriendCount}
					<span class="count">{data.pendingFriendCount}</span>
				{/if}
			</a>
		{/each}
	</nav>
	<div class="ah-top-user">
		{#if data.user}
			<a href="/customize" class="ah-btn ghost sm">Customize</a>
			<a href={`/u/${data.user.handle}`} style="display:flex;align-items:center;gap:6px">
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
	<span class="ah-footer-secret">Psst: click the wordmark after dark.</span>
</footer>
