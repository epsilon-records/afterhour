<script lang="ts">
	import './admin.css';
	import type { Snippet } from 'svelte';
	import { page } from '$app/state';
	import type { LayoutData } from './$types';

	let { data, children }: { data: LayoutData; children: Snippet } = $props();
	const admin = $derived(data.admin);

	const tabs = [
		['/admin', 'Overview'],
		['/admin/reports', 'Reports'],
		['/admin/people', 'People'],
		['/admin/content', 'Content'],
		['/admin/settings', 'Settings'],
		['/admin/signals', 'Signals'],
		['/admin/audit', 'Audit']
	] as const;

	const isActive = (path: string) =>
		path === '/admin' ? page.url.pathname === '/admin' : page.url.pathname.startsWith(path);
</script>

<div class="admin">
	<header class="admin-head">
		<div class="brand">
			<span class="mark">A</span>
			<div>
				<h1>Afterhour admin</h1>
				<p>
					Signed in as <strong>{admin.handle}</strong>
					{#if admin.epsilonKitId}
						<code title="EpsilonKit ID">{admin.epsilonKitId.slice(0, 12)}…</code>
					{/if}
				</p>
			</div>
		</div>
		<nav class="admin-nav" aria-label="Admin sections">
			{#each tabs as [path, label] (path)}
				<a href={path} class={isActive(path) ? 'active' : ''}>{label}</a>
			{/each}
		</nav>
	</header>
	<main class="admin-body">
		{@render children()}
	</main>
</div>

<style>
	.admin {
		display: flex;
		flex-direction: column;
		gap: 18px;
		padding: 8px 0 48px;
	}
	.admin-head {
		display: flex;
		flex-wrap: wrap;
		align-items: end;
		justify-content: space-between;
		gap: 14px;
		border-bottom: 1px solid var(--border);
		padding-bottom: 14px;
	}
	.brand {
		display: flex;
		gap: 12px;
		align-items: center;
	}
	.mark {
		display: grid;
		place-items: center;
		width: 44px;
		height: 44px;
		border-radius: 12px;
		background: var(--orange);
		color: var(--ink);
		font-weight: 800;
		font-size: 24px;
	}
	.admin-head h1 {
		margin: 0;
		font-size: 20px;
		letter-spacing: -0.02em;
	}
	.admin-head p {
		margin: 2px 0 0;
		font-size: 13px;
		color: var(--muted);
	}
	.admin-head code {
		font-family: var(--mono);
		font-size: 11px;
		padding: 2px 6px;
		border-radius: 6px;
		border: 1px solid var(--border);
	}
	.admin-nav {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.admin-nav a {
		padding: 7px 14px;
		border-radius: 999px;
		border: 1px solid var(--border);
		font-size: 13px;
		font-weight: 600;
		text-decoration: none;
		color: var(--muted);
	}
	.admin-nav a:hover {
		color: var(--text);
		border-color: var(--border-strong);
	}
	.admin-nav a.active {
		background: var(--orange);
		border-color: var(--orange);
		color: var(--ink);
	}
	.admin-body {
		min-height: 60vh;
	}
</style>
