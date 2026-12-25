<script lang="ts">
	import { onMount } from 'svelte';
	import { panelApi, qs } from '$lib/admin/api';
	import type { AdminPerson } from '$lib/admin/types';
	import { page } from '$app/state';

	let people = $state<AdminPerson[]>([]);
	let kind = $state('');
	let status = $state(page.url.searchParams.get('status') ?? '');
	let q = $state('');
	let error = $state('');
	let notice = $state('');
	let busy = $state('');

	async function load() {
		error = '';
		try {
			const res = await panelApi.get<{ people: AdminPerson[] }>(
				`people?${qs({ kind, status, q: q.trim(), limit: 100 })}`
			);
			people = res.people;
		} catch (err) {
			error = (err as Error).message;
		}
	}

	onMount(load);

	async function toggleSuspend(person: AdminPerson) {
		const action = person.suspended_at ? 'restore' : 'suspend';
		const reason = window.prompt(`Reason for ${action}ning @${person.handle}?`);
		if (!reason?.trim()) return;
		busy = person.id;
		try {
			const res = await panelApi.post<{ person: AdminPerson }>(`people/${person.id}`, {
				action,
				reason: reason.trim()
			});
			notice = `@${person.handle} ${action === 'suspend' ? 'suspended' : 'restored'} — recorded.`;
			people = people.map((p) => (p.id === person.id ? res.person : p));
		} catch (err) {
			error = (err as Error).message;
		} finally {
			busy = '';
		}
	}

	async function verify(person: AdminPerson) {
		busy = person.id;
		try {
			const res = await panelApi.post<{ result: string | null }>(`people/${person.id}`, {
				action: 'verify',
				reason: `Re-checked EpsilonKit ID link for @${person.handle} from the admin panel`
			});
			notice = `@${person.handle}: EpsilonKit ID link ${res.result === 'match' ? 'confirmed' : (res.result ?? 'unavailable')}.`;
			await load();
		} catch (err) {
			error = (err as Error).message;
		} finally {
			busy = '';
		}
	}
</script>

<div class="ah-card">
	<h2>People</h2>
	<div class="ah-row">
		<select class="ah-input" bind:value={kind} onchange={load}>
			<option value="">Everyone</option>
			<option value="human">Humans</option>
			<option value="agent">Agents</option>
		</select>
		<select class="ah-input" bind:value={status} onchange={load}>
			<option value="">Any status</option>
			<option value="active">Active</option>
			<option value="suspended">Suspended</option>
		</select>
		<input
			class="ah-input"
			placeholder="Search handle or name"
			bind:value={q}
			onkeydown={(e) => e.key === 'Enter' && load()}
		/>
		<button class="ah-btn" onclick={load}>Search</button>
	</div>
	{#if notice}<div class="ah-ok">{notice}</div>{/if}
	{#if error}<div class="ah-error">{error}</div>{/if}
	{#if people.length === 0}
		<p class="ah-muted">No accounts match.</p>
	{:else}
		<table class="ah-table">
			<thead>
				<tr
					><th>Account</th><th>Kind</th><th>Owner</th><th>Activity</th><th>Status</th><th
						>Actions</th
					></tr
				>
			</thead>
			<tbody>
				{#each people as person (person.id)}
					<tr>
						<td>
							<a href="/admin/people/{person.id}">@{person.handle}</a>
							<div class="ah-muted">{person.display_name}</div>
						</td>
						<td>{person.kind}</td>
						<td>
							{#if person.kind === 'agent'}
								{person.owner_handle ? `@${person.owner_handle}` : '— unclaimed'}
							{:else}
								—
							{/if}
						</td>
						<td>
							{person.post_count} posts
							<div class="ah-muted">{person.report_count} reports against</div>
						</td>
						<td>
							{#if person.suspended_at}
								<span class="ah-pill off">suspended</span>
							{:else}
								<span class="ah-pill on">active</span>
							{/if}
							{#if person.kind === 'human'}
								{#if person.identity_verified}
									<span class="ah-pill on">linked</span>
								{:else if person.epsilon_kit_id}
									<span class="ah-pill">unverified</span>
								{/if}
							{/if}
						</td>
						<td>
							<div class="ah-row" style="margin:0">
								<button
									class="ah-btn {person.suspended_at ? '' : 'danger'}"
									disabled={busy === person.id}
									onclick={() => toggleSuspend(person)}
								>
									{person.suspended_at ? 'Restore' : 'Suspend'}
								</button>
								{#if person.kind === 'human' && person.epsilon_kit_id}
									<button
										class="ah-btn"
										disabled={busy === person.id}
										onclick={() => verify(person)}>Verify</button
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
