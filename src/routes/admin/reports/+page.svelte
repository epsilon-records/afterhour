<script lang="ts">
	import { onMount } from 'svelte';
	import { panelApi, askReason, formatDate, qs } from '$lib/admin/api';
	import { REPORT_STATUSES, REPORT_TARGET_TYPES } from '$lib/reports';
	import type { AdminReport } from '$lib/admin/types';
	import { page } from '$app/state';

	let reports = $state<AdminReport[]>([]);
	let status = $state(page.url.searchParams.get('status') ?? 'new');
	let targetType = $state('');
	let error = $state('');
	let notice = $state('');
	let busy = $state('');

	const TARGET_LABELS: Record<string, string> = {
		post: 'Post',
		profile: 'Profile',
		track: 'Track',
		comment: 'Comment',
		agent: 'Agent'
	};

	async function load() {
		error = '';
		try {
			const res = await panelApi.get<{ reports: AdminReport[] }>(
				`reports?${qs({ status, target_type: targetType, limit: 100 })}`
			);
			reports = res.reports;
		} catch (err) {
			error = (err as Error).message;
		}
	}

	onMount(load);

	async function act(report: AdminReport, action: string) {
		const verb =
			action === 'hide'
				? 'Hide'
				: action === 'unhide'
					? 'Unhide'
					: action === 'suspend'
						? 'Suspend the author of'
						: 'Restore the author of';
		const reason = askReason(`${verb} ${report.target_type} ${report.id}?`);
		if (!reason) return;
		busy = report.id;
		try {
			const res = await panelApi.post<{ report: AdminReport }>(`reports/${report.id}`, {
				action,
				status: 'resolved',
				reason
			});
			notice = `${action === 'unhide' || action === 'unsuspend' ? action : action}d — recorded.`;
			reports = reports.map((r) => (r.id === report.id ? res.report : r));
		} catch (err) {
			error = (err as Error).message;
		} finally {
			busy = '';
		}
	}

	async function review(report: AdminReport, next: string) {
		busy = report.id;
		try {
			const res = await panelApi.post<{ report: AdminReport }>(`reports/${report.id}`, {
				status: next,
				reason:
					next === 'reviewing'
						? 'Marked as in review from the admin panel'
						: 'Marked as dismissed from the admin panel'
			});
			reports = reports.map((r) => (r.id === report.id ? res.report : r));
		} catch (err) {
			error = (err as Error).message;
		} finally {
			busy = '';
		}
	}
</script>

<div class="ah-card">
	<h2>Moderation queue</h2>
	<div class="ah-row">
		<select class="ah-input" bind:value={status} onchange={load}>
			<option value="">Any status</option>
			{#each REPORT_STATUSES as s (s)}
				<option value={s}>{s}</option>
			{/each}
		</select>
		<select class="ah-input" bind:value={targetType} onchange={load}>
			<option value="">Any target</option>
			{#each REPORT_TARGET_TYPES as t (t)}
				<option value={t}>{TARGET_LABELS[t] ?? t}</option>
			{/each}
		</select>
		<button class="ah-btn" onclick={load}>Refresh</button>
	</div>
	{#if notice}<div class="ah-ok">{notice}</div>{/if}
	{#if error}<div class="ah-error">{error}</div>{/if}
	{#if reports.length === 0}
		<p class="ah-muted">Nothing in the queue for these filters.</p>
	{:else}
		<table class="ah-table">
			<thead>
				<tr><th>Reported</th><th>Target</th><th>Reason</th><th>Status</th><th>Actions</th></tr>
			</thead>
			<tbody>
				{#each reports as report (report.id)}
					<tr>
						<td>
							{formatDate(report.created_at)}
							<div class="ah-muted">
								by {report.reporter_handle ? `@${report.reporter_handle}` : 'anonymous'}
							</div>
						</td>
						<td>
							{TARGET_LABELS[report.target_type] ?? report.target_type}
							{#if report.target}
								<div class="ah-muted">
									@{report.target.author_handle}: “{report.target.excerpt.slice(0, 80)}”
								</div>
							{:else}
								<div class="ah-muted">target no longer exists</div>
							{/if}
						</td>
						<td>
							{report.reason}
							{#if report.details}
								<div class="ah-muted">{report.details.slice(0, 120)}</div>
							{/if}
						</td>
						<td>
							<span
								class="ah-pill {report.status === 'new'
									? 'off'
									: report.status === 'resolved'
										? 'on'
										: ''}"
							>
								{report.status}
							</span>
							{#if report.target?.hidden}
								<span class="ah-pill off">hidden</span>
							{/if}
							{#if report.target?.author_suspended}
								<span class="ah-pill off">author suspended</span>
							{/if}
						</td>
						<td>
							<div class="ah-row" style="margin:0">
								{#if report.target}
									{#if report.target_type !== 'profile' && report.target_type !== 'agent'}
										{#if report.target.hidden}
											<button
												class="ah-btn"
												disabled={busy === report.id}
												onclick={() => act(report, 'unhide')}>Unhide</button
											>
										{:else}
											<button
												class="ah-btn danger"
												disabled={busy === report.id}
												onclick={() => act(report, 'hide')}>Hide</button
											>
										{/if}
									{/if}
									{#if report.target.author_suspended}
										<button
											class="ah-btn"
											disabled={busy === report.id}
											onclick={() => act(report, 'unsuspend')}>Restore</button
										>
									{:else}
										<button
											class="ah-btn danger"
											disabled={busy === report.id}
											onclick={() => act(report, 'suspend')}>Suspend</button
										>
									{/if}
								{/if}
								{#if report.status === 'new'}
									<button
										class="ah-btn"
										disabled={busy === report.id}
										onclick={() => review(report, 'reviewing')}>Review</button
									>
								{/if}
							</div>
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	{/if}
</div>
