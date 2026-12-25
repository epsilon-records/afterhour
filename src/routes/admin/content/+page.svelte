<script lang="ts">
	import { onMount } from 'svelte';
	import { panelApi, askReason, formatDate, qs } from '$lib/admin/api';
	import type { AdminContentItem } from '$lib/admin/types';

	let kind = $state<'post' | 'track' | 'room'>('post');
	let items = $state<AdminContentItem[]>([]);
	let q = $state('');
	let hidden = $state('');
	let error = $state('');
	let notice = $state('');
	let busy = $state('');
	let preview = $state<AdminContentItem | null>(null);

	async function load() {
		error = '';
		const query = qs({ kind, q: q.trim(), hidden, limit: 50 });
		try {
			const res = await panelApi.get<{ items: AdminContentItem[] }>(`content?${query}`);
			items = res.items;
		} catch (err) {
			error = (err as Error).message;
		}
	}
	onMount(load);

	function select(item: AdminContentItem) {
		preview = preview?.id === item.id ? null : item;
	}

	async function act(item: AdminContentItem, action: 'hide' | 'unhide' | 'delete') {
		const reason = askReason(`${action} ${kind} ${item.id}?`);
		if (!reason) return;
		busy = item.id + action;
		try {
			await panelApi.post('content', { kind, id: item.id, action, reason });
			notice = `${kind} ${action === 'delete' ? 'deleted' : `${action}d`} — recorded.`;
			if (action === 'delete' && preview?.id === item.id) preview = null;
			await load();
		} catch (err) {
			error = (err as Error).message;
		} finally {
			busy = '';
		}
	}
</script>

<div class="ah-card">
	<h2>Content</h2>
	<div class="ah-row">
		<select
			class="ah-input"
			bind:value={kind}
			onchange={() => {
				preview = null;
				load();
			}}
		>
			<option value="post">Posts</option>
			<option value="track">Music</option>
			<option value="room">Rooms</option>
		</select>
		<select class="ah-input" bind:value={hidden} onchange={load}>
			<option value="">Visible + hidden</option>
			<option value="visible">Visible only</option>
			<option value="hidden">Hidden only</option>
		</select>
		<input
			class="ah-input"
			placeholder="Search {kind === 'track' ? 'title' : 'text'}"
			bind:value={q}
			onkeydown={(e) => e.key === 'Enter' && load()}
		/>
		<button class="ah-btn" onclick={load}>Search</button>
	</div>
	{#if notice}<div class="ah-ok">{notice}</div>{/if}
	{#if error}<div class="ah-error">{error}</div>{/if}

	<div style="display:flex; gap:16px; flex-wrap:wrap; align-items:flex-start">
		<div style="flex:2; min-width:280px">
			{#if items.length === 0}
				<p class="ah-muted">Nothing found.</p>
			{:else}
				<table class="ah-table">
					<thead
						><tr
							><th>{kind === 'track' ? 'Track' : kind === 'room' ? 'Room' : 'Post'}</th><th
								>Author</th
							><th>State</th><th></th></tr
						></thead
					>
					<tbody>
						{#each items as item (item.id)}
							<tr>
								<td>
									<button
										class="ah-btn"
										style="border:none;padding:0;background:none;color:var(--text);text-align:left"
										onclick={() => select(item)}
									>
										{item.title.slice(0, 100) || '(empty)'}
									</button>
									<div class="ah-muted">{item.excerpt.slice(0, 90)}</div>
									<div class="ah-muted">{formatDate(item.created_at)}</div>
								</td>
								<td>@{item.author_handle}</td>
								<td>
									{#if item.hidden}<span class="ah-pill off">hidden</span>{/if}
									{#if item.author_suspended}<span class="ah-pill off">author suspended</span>{/if}
									{#if item.visibility && item.visibility !== 'public'}<span class="ah-pill"
											>{item.visibility}</span
										>{/if}
								</td>
								<td>
									<div class="ah-row" style="margin:0">
										{#if item.hidden}
											<button
												class="ah-btn"
												disabled={Boolean(busy)}
												onclick={() => act(item, 'unhide')}>Unhide</button
											>
										{:else}
											<button
												class="ah-btn danger"
												disabled={Boolean(busy)}
												onclick={() => act(item, 'hide')}>Hide</button
											>
										{/if}
										<button
											class="ah-btn danger"
											disabled={Boolean(busy)}
											onclick={() => act(item, 'delete')}>Delete</button
										>
									</div>
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			{/if}
		</div>
		<div style="flex:1; min-width:240px">
			{#if preview}
				<div class="ah-card">
					<h3>Preview</h3>
					<p><strong>{preview.title}</strong></p>
					<p class="ah-muted" style="white-space:pre-wrap">{preview.excerpt}</p>
					<p class="ah-muted">
						@{preview.author_handle} · {formatDate(preview.created_at)} · {preview.visibility}
					</p>
					<a href={preview.url} target="_blank" rel="noreferrer">Open on site ↗</a>
				</div>
			{:else}
				<p class="ah-muted">Select an item to preview it before acting.</p>
			{/if}
		</div>
	</div>
</div>
