<script lang="ts">
	import { onMount } from 'svelte';
	import { panelApi, formatDate } from '$lib/admin/api';
	import type { SignalsData } from '$lib/admin/types';

	let signals = $state<SignalsData | null>(null);
	let error = $state('');

	onMount(() => {
		panelApi
			.get<SignalsData>('signals')
			.then((res) => (signals = res))
			.catch((err) => (error = err.message));
	});

	const maxReports = $derived(
		signals ? Math.max(1, ...signals.report_volume.map((d) => d.reports)) : 1
	);
</script>

{#if error}<div class="ah-error">{error}</div>{/if}
{#if signals}
	<div class="ah-stats">
		<div class="ah-stat"><b>{signals.totals.new_reports}</b><span>new reports</span></div>
		<div class="ah-stat">
			<b>{signals.totals.suspended_accounts}</b><span>suspended accounts</span>
		</div>
		<div class="ah-stat"><b>{signals.totals.hidden_posts}</b><span>hidden posts</span></div>
		<div class="ah-stat"><b>{signals.totals.hidden_tracks}</b><span>hidden tracks</span></div>
		<div class="ah-stat"><b>{signals.totals.hidden_rooms}</b><span>hidden rooms</span></div>
		<div class="ah-stat">
			<b>{signals.anonymous_share}%</b><span>anonymous reports (recent)</span>
		</div>
	</div>

	<div class="ah-card">
		<h2>Report volume — last 14 days</h2>
		<div class="ah-bars">
			{#each signals.report_volume as day (day.day)}
				<div>
					<div
						class="ah-bar"
						style="height:{Math.max(2, (day.reports / maxReports) * 80)}px"
						title="{day.day}: {day.reports}"
					></div>
					{day.reports > 0 ? day.reports : ''}
				</div>
			{/each}
		</div>
	</div>

	<div class="ah-card">
		<h2>By status / type</h2>
		<div class="ah-row">
			{#each signals.by_status as s (s.status)}
				<span class="ah-pill">{s.status}: {s.count}</span>
			{/each}
		</div>
		<div class="ah-row">
			{#each signals.by_type as t (t.target_type)}
				<span class="ah-pill">{t.target_type}: {t.count}</span>
			{/each}
		</div>
		{#if signals.top_targets.length}
			<h3>Most reported targets</h3>
			<table class="ah-table">
				<thead><tr><th>Type</th><th>Target</th><th>Reports</th></tr></thead>
				<tbody>
					{#each signals.top_targets as t (`${t.target_type}:${t.target_id}`)}
						<tr>
							<td>{t.target_type}</td>
							<td>{t.target_id}</td>
							<td>{t.count}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		{/if}
	</div>

	<div class="ah-card">
		<h2>Rate-limit hits</h2>
		<p class="ah-muted">Blocked requests counted since the process started.</p>
		{#if signals.rate_limits.some((r) => r.blocked > 0)}
			<table class="ah-table">
				<thead
					><tr
						><th>Action</th><th>Blocked</th><th>Keys tracked</th><th>Current limit</th><th
							>Last hit</th
						></tr
					></thead
				>
				<tbody>
					{#each signals.rate_limits.filter((r) => r.blocked > 0) as r (r.action)}
						<tr>
							<td><code>{r.action}</code></td>
							<td>{r.blocked}</td>
							<td>{r.keys_tracked}</td>
							<td>{r.current_max}/{r.window_seconds}s</td>
							<td>{formatDate(r.last_blocked_at)}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		{:else}
			<p class="ah-muted">No rate limits hit recently.</p>
		{/if}
	</div>
{:else}
	<p class="ah-muted">Loading signals…</p>
{/if}
