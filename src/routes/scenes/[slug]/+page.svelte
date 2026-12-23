<script lang="ts">
	import PostCard from '$lib/components/PostCard.svelte';
	import { formatRoomTime } from '$lib/format';

	let { data } = $props();
</script>

<main class="ah-page" style="max-width:760px">
	<div class="ah-top" style="margin-bottom:8px">
		<div>
			<a href="/scenes" class="ah-handle" style="text-decoration:none">← All scenes</a>
			<h1 class="ah-title" style="font-size:22px">#{data.scene.slug} · {data.scene.name}</h1>
		</div>
		{#if data.user}
			<form method="POST" action="?/toggleJoin" style="margin:0">
				<button class={`ah-btn sm ${data.joined ? 'on' : 'ghost'}`} type="submit">
					{data.joined ? 'Joined ✓' : '+ Join scene'}
				</button>
			</form>
		{:else}
			<a class="ah-btn ghost sm" href={`/login?next=/scenes/${data.scene.slug}`}>+ Join scene</a>
		{/if}
	</div>
	<div class="ah-panel" style="margin-bottom:12px">
		<p class="ah-about" style="margin:0">{data.scene.description}</p>
		<div class="meta" style="font-size:10px;color:#999">
			Rules: {data.scene.rules} · {data.scene.member_count} members · {data.scene.post_count} posts
		</div>
		<div class="ah-tags">
			{#each data.scene.tags.split(',').filter(Boolean) as tag (tag)}
				<span class="ah-tag">#{tag.trim()}</span>
			{/each}
		</div>
	</div>
	{#if data.radioShows.length}
		<div class="ah-panel" style="margin-bottom:12px">
			<div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
				<div class="ah-h" style="margin:0">Scene Radio</div>
				<a class="ah-handle" href={`/radio?scene=${data.scene.slug}`}>Full schedule →</a>
			</div>
			<div style="display:flex;flex-direction:column;gap:6px;margin-top:6px">
				{#each data.radioShows as show (show.id)}
					<div
						style="display:flex;justify-content:space-between;gap:8px;align-items:center;flex-wrap:wrap"
					>
						<div>
							<a href={`/rooms/${show.slug}`} class="ah-name" style="text-decoration:none"
								>{show.title}</a
							>
							<span class="ah-handle">
								· {formatRoomTime(show.starts_at)} · @{show.host_handle}</span
							>
						</div>
						<span class={`ah-badge ${show.status === 'live' ? 'live' : ''}`}>
							{show.status === 'live' ? 'On air' : 'Upcoming'}
						</span>
					</div>
				{/each}
			</div>
		</div>
	{/if}
	<div style="display:flex;flex-direction:column;gap:12px">
		{#each data.posts as post (post.id)}
			<PostCard {post} viewer={data.user} replies={data.repliesByPost[post.id] ?? []} />
		{:else}
			<div class="ah-card"><p class="ah-empty">No posts in this scene yet.</p></div>
		{/each}
		{#if data.nextHref}<a class="ah-btn ghost sm" href={data.nextHref}>Older posts</a>{/if}
	</div>
</main>
