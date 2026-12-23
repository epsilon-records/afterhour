<script lang="ts">
	let { data, form } = $props();
</script>

<main class="ah-page" style="max-width:980px">
	<div class="ah-top" style="margin-bottom:12px">
		<div>
			<h1 class="ah-title" style="font-size:22px">Scenes</h1>
			<p class="ah-prose" style="margin:4px 0 0">
				Small public communities with their own moderators, house rules and norms. Anyone can join,
				leave, or post with an explicit scene tag.
			</p>
		</div>
		<a class="ah-btn ghost sm" href="/">Back to feed</a>
	</div>
	{#if form?.error}<div class="ah-error" style="margin-bottom:10px">{form.error}</div>{/if}
	<div class="ah-grid2" style="grid-template-columns:repeat(auto-fill,minmax(280px,1fr))">
		{#each data.scenes as scene (scene.id)}
			<div class="ah-panel">
				<div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start">
					<a href={`/scenes/${scene.slug}`} style="text-decoration:none">
						<div class="ah-name" style="font-size:14px">#{scene.slug}</div>
						<div class="ah-handle">{scene.name}</div>
					</a>
					<span class="ah-badge">{scene.member_count} members</span>
				</div>
				<p class="ah-about" style="margin:0">{scene.description}</p>
				<div class="ah-tags">
					{#each scene.tags.split(',').filter(Boolean) as tag (tag)}
						<span class="ah-tag">#{tag.trim()}</span>
					{/each}
				</div>
				<div class="meta" style="font-size:10px;color:#888">House rules: {scene.rules}</div>
				<div
					style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:auto"
				>
					<span class="ah-handle">{scene.post_count} posts</span>
					{#if data.user}
						<form method="POST" action="?/toggleJoin" style="margin:0">
							<input type="hidden" name="sceneId" value={scene.id} />
							<button class={`ah-btn sm ${scene.joined ? 'on' : 'ghost'}`} type="submit">
								{scene.joined ? 'Joined ✓' : '+ Join'}
							</button>
						</form>
					{:else}
						<a class="ah-btn ghost sm" href="/login?next=/scenes">+ Join</a>
					{/if}
				</div>
			</div>
		{/each}
	</div>
</main>
