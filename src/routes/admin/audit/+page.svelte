<script lang="ts">
	import { onMount } from 'svelte';
	import { panelApi, formatDate, qs } from '$lib/admin/api';
	import type { AuditAction } from '$lib/admin/types';

	let actions = $state<AuditAction[]>([]);
	let actionFilter = $state('');
	let targetFilter = $state('');
	let error = $state('');
	let offset = $state(0);
	const pageSize = 50;

	async function load() {
		const query = qs({
			limit: pageSize,
			offset,
			action: actionFilter.trim(),
			target: targetFilter.trim()
		});
		try {
			const res = await panelApi.get<{ actions: AuditAction[] }>(`audit?${query}`);
			actions = res.actions;
			error = '';
		} catch (err) {
			error = (err as Error).message;
		}
	}
	onMount(load);

	const groups = ['report', 'person', 'content', 'settings', 'token'];
</script>

<div class="ah-card">
	<h2>Audit log</h2>
	<div class="ah-row">
		{#each groups as g (g)}
			<button
				class="ah-btn {actionFilter === g ? 'primary' : ''}"
				onclick={() => {
					actionFilter = g === actionFilter ? '' : g;
					offset = 0;
					load();
				}}
			>
				{g}
			</button>
		{/each}
		<input
			class="ah-input"
			placeholder="target id or type"
			bind:value={targetFilter}
			onkeydown={(e) => e.key === 'Enter' && ((offset = 0), load())}
		/>
		<button
			class="ah-btn"
			onclick={() => {
				offset = 0;
				load();
			}}>Search</button
		>
	</div>
	{#if error}<div class="ah-error">{error}</div>{/if}
	<div class="ah-row">
		<button
			class="ah-btn"
			disabled={offset === 0}
			onclick={() => {
				offset -= pageSize;
				load();
			}}>← Newer</button
		>
		<button
			class="ah-btn"
			disabled={actions.length < pageSize}
			onclick={() => {
				offset += pageSize;
				load();
			}}>Older →</button
		>
	</div>
	{#if actions.length === 0}
		<p class="ah-muted">No matching actions.</p>
	{:else}
		<table class="ah-table">
			<thead>
				<tr
					><th>When</th><th>Who</th><th>Action</th><th>Target</th><th>Reason</th><th>Detail</th></tr
				>
			</thead>
			<tbody>
				{#each actions as a (a.id)}
					<tr>
						<td>{formatDate(a.created_at)}</td>
						<td
							>{a.actor_label}
							<div class="ah-muted">{a.actor_kind}</div></td
						>
						<td><code>{a.action}</code></td>
						<td
							>{a.target_type ?? ''}{#if a.target_id}<div class="ah-muted">
									{a.target_id.slice(0, 24)}
								</div>{/if}</td
						>
						<td>{a.reason ?? '—'}</td>
						<td class="ah-muted" style="max-width:240px;word-break:break-all">{a.detail ?? ''}</td>
					</tr>
				{/each}
			</tbody>
		</table>
	{/if}
</div>
