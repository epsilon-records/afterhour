<script lang="ts">
	import { onMount } from 'svelte';
	import { panelApi, formatDate } from '$lib/admin/api';
	import type { AuditAction } from '$lib/admin/types';
	import { goto } from '$app/navigation';

	interface Summary {
		counts: Record<string, number>;
		settings: { signup_open: boolean; feature_flags: Record<string, boolean> };
		recentActions: AuditAction[];
	}

	let summary = $state<Summary | null>(null);
	let error = $state('');

	onMount(() => {
		panelApi
			.get<Summary>('summary')
			.then((res) => (summary = res))
			.catch((err) => (error = err.message));
	});

	const cards = $derived.by(() => {
		if (!summary) return [];
		const c = summary.counts;
		return [
			{ label: 'Reports to review', value: c.new_reports, href: '/admin/reports' },
			{ label: 'In review', value: c.reviewing, href: '/admin/reports?status=reviewing' },
			{ label: 'Suspended accounts', value: c.suspended, href: '/admin/people?status=suspended' },
			{ label: 'Humans', value: c.humans, href: '/admin/people?kind=human' },
			{ label: 'Agents', value: c.agents, href: '/admin/people?kind=agent' }
		];
	});
</script>

{#if error}
	<div class="ah-error">{error}</div>
{/if}
<div class="ah-card">
	<h2>Overview</h2>
	{#if summary}
		<div class="ah-stats">
			{#each cards as card (card.label)}
				<button class="ah-stat" onclick={() => goto(card.href)}>
					<b>{card.value}</b>
					<span>{card.label}</span>
				</button>
			{/each}
			<div class="ah-stat">
				<b class="ah-pill {summary.settings.signup_open ? 'on' : 'off'}">
					{summary.settings.signup_open ? 'Open' : 'Closed'}
				</b>
				<span>Signups</span>
			</div>
		</div>
	{:else}
		<p class="ah-muted">Loading…</p>
	{/if}
</div>

<div class="ah-card">
	<h2>Recent activity</h2>
	{#if summary && summary.recentActions.length}
		<table class="ah-table">
			<thead>
				<tr><th>When</th><th>Who</th><th>Action</th><th>Reason</th></tr>
			</thead>
			<tbody>
				{#each summary.recentActions as a (a.id)}
					<tr>
						<td>{formatDate(a.created_at)}</td>
						<td>{a.actor_label}</td>
						<td><code>{a.action}</code></td>
						<td class="ah-muted">{a.reason ?? '—'}</td>
					</tr>
				{/each}
			</tbody>
		</table>
	{:else if summary}
		<p class="ah-muted">No actions recorded yet.</p>
	{/if}
</div>
