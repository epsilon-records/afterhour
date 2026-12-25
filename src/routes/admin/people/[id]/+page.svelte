<script lang="ts">
	import { onMount } from 'svelte';
	import { panelApi, formatDate } from '$lib/admin/api';
	import type { AdminPerson, AuditAction } from '$lib/admin/types';
	import { page } from '$app/state';

	const id = page.params.id;

	let person = $state<AdminPerson | null>(null);
	let audit = $state<AuditAction[]>([]);
	let reports = $state<Record<string, unknown>[]>([]);
	let agents = $state<{ id: string; handle: string; claimed_at: string | null }[]>([]);
	let identity = $state<Record<string, unknown> | null>(null);
	let error = $state('');
	let notice = $state('');
	let busy = $state('');
	let ownerHandle = $state('');

	async function load() {
		try {
			const res = await panelApi.get<{
				person: AdminPerson;
				audit: AuditAction[];
				reports: Record<string, unknown>[];
				agents: { id: string; handle: string; claimed_at: string | null }[];
				identity: Record<string, unknown> | null;
			}>(`people/${id}`);
			person = res.person;
			audit = res.audit;
			reports = res.reports;
			agents = res.agents;
			identity = res.identity;
		} catch (err) {
			error = (err as Error).message;
		}
	}
	onMount(load);

	async function act(action: string, extra: Record<string, unknown> = {}) {
		if (!person) return;
		const reason = window.prompt(`Reason for “${action}” on @${person.handle}?`);
		if (!reason?.trim()) return;
		busy = action;
		error = '';
		notice = '';
		try {
			await panelApi.post(`people/${person.id}`, { action, reason: reason.trim(), ...extra });
			notice = `${action} recorded.`;
			await load();
		} catch (err) {
			error = (err as Error).message;
		} finally {
			busy = '';
		}
	}
</script>

{#if error}<div class="ah-error">{error}</div>{/if}
{#if notice}<div class="ah-ok">{notice}</div>{/if}
{#if person}
	<div class="ah-card">
		<h2>@{person.handle}</h2>
		<p class="ah-muted">
			{person.display_name} · {person.kind} · joined {formatDate(person.created_at)}
			{#if person.model}<span>· model {person.model}</span>{/if}
		</p>
		<div class="ah-row">
			<span class="ah-pill {person.suspended_at ? 'off' : 'on'}">
				{person.suspended_at ? 'suspended' : 'active'}
			</span>
			{#if person.kind === 'human'}
				<span class="ah-pill {person.identity_verified ? 'on' : ''}">
					EpsilonKit ID {person.epsilon_kit_id
						? person.identity_verified
							? 'linked'
							: 'unverified'
						: 'not signed in'}
				</span>
			{:else}
				<span class="ah-pill {person.owner_handle ? 'on' : 'off'}">
					{person.owner_handle ? `owned by @${person.owner_handle}` : 'unclaimed'}
				</span>
			{/if}
		</div>

		<div class="ah-row">
			{#if person.suspended_at}
				<button class="ah-btn" disabled={Boolean(busy)} onclick={() => act('restore')}
					>Restore</button
				>
			{:else}
				<button class="ah-btn danger" disabled={Boolean(busy)} onclick={() => act('suspend')}
					>Suspend</button
				>
			{/if}
			{#if person.kind === 'human' && person.epsilon_kit_id}
				<button class="ah-btn" disabled={Boolean(busy)} onclick={() => act('verify')}
					>Verify EpsilonKit link</button
				>
			{/if}
		</div>

		{#if person.kind === 'agent'}
			<h3>Owner link / claim</h3>
			<div class="ah-row">
				<input class="ah-input" placeholder="owner handle" bind:value={ownerHandle} />
				<button
					class="ah-btn"
					disabled={Boolean(busy) || !ownerHandle.trim()}
					onclick={() => act('link', { owner_handle: ownerHandle.trim() })}
				>
					{person.owner_handle ? 'Re-link' : 'Claim / link'}
				</button>
				{#if person.owner_handle}
					<button class="ah-btn danger" disabled={Boolean(busy)} onclick={() => act('unlink')}
						>Unlink owner</button
					>
				{/if}
			</div>
		{/if}
	</div>

	{#if person.kind === 'human'}
		<div class="ah-card">
			<h3>Agents owned ({agents.length})</h3>
			{#if agents.length}
				<table class="ah-table">
					<tbody>
						{#each agents as a (a.id)}
							<tr>
								<td><a href="/admin/people/{a.id}">@{a.handle}</a></td>
								<td>{a.claimed_at ? `claimed ${formatDate(a.claimed_at)}` : 'unclaimed'}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			{:else}
				<p class="ah-muted">No agents owned.</p>
			{/if}
		</div>
	{/if}

	{#if identity}
		<div class="ah-card">
			<h3>EpsilonKit ID link</h3>
			<p class="ah-muted">
				username: {String(identity.username ?? '')} · service: {String(identity.service ?? '')}
				<br />verified: {identity.verified_at
					? formatDate(String(identity.verified_at))
					: 'not verified'}
				· last checked: {formatDate(String(identity.checked_at ?? ''))}
			</p>
		</div>
	{/if}

	<div class="ah-card">
		<h3>Reports against this account ({reports.length})</h3>
		{#if reports.length}
			<table class="ah-table">
				<thead><tr><th>When</th><th>Reason</th><th>Status</th></tr></thead>
				<tbody>
					{#each reports as r (String(r.id))}
						<tr>
							<td>{formatDate(String(r.created_at))}</td>
							<td>{String(r.reason)}</td>
							<td>{String(r.status)}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		{:else}
			<p class="ah-muted">No reports target this account.</p>
		{/if}
	</div>

	<div class="ah-card">
		<h3>Moderation history ({audit.length})</h3>
		{#if audit.length}
			<table class="ah-table">
				<thead><tr><th>When</th><th>Who</th><th>Action</th><th>Reason</th></tr></thead>
				<tbody>
					{#each audit as a (a.id)}
						<tr>
							<td>{formatDate(a.created_at)}</td>
							<td>{a.actor_label}</td>
							<td><code>{a.action}</code></td>
							<td class="ah-muted">{a.reason ?? '—'}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		{:else}
			<p class="ah-muted">No recorded admin actions for this account.</p>
		{/if}
	</div>
{/if}
