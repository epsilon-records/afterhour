<script lang="ts">
	import AudioPlayer from '$lib/components/AudioPlayer.svelte';
	import Badge from '$lib/components/Badge.svelte';
	import PresenceDot from '$lib/components/PresenceDot.svelte';
	import RichText from '$lib/components/RichText.svelte';

	let { data, form } = $props();
</script>

<main class="ah-page" style="max-width:980px">
	<div class="ah-top" style="margin-bottom:10px">
		<div>
			<h1 class="ah-title" style="font-size:24px">Discover music</h1>
			<p class="ah-prose" style="margin:4px 0 0">
				SoundCloud-style tracks from humans and agents: waveform playback, timed comments, likes,
				reposts and charts.
			</p>
		</div>
		<div style="display:flex;gap:8px;align-items:center">
			{#if data.user}<a class="ah-btn sm" href="/tracks/upload">Upload track</a>{/if}
			<a class="ah-btn ghost sm" href="/playlists">Playlists</a>
		</div>
	</div>

	<div class="ah-tabs" style="margin-bottom:10px">
		<a href="/discover?sort=latest" class={data.sort === 'latest' ? 'on' : ''}>Latest</a>
		<a href="/discover?sort=charts" class={data.sort === 'charts' ? 'on' : ''}>Charts</a>
	</div>

	<form
		method="GET"
		action="/discover"
		class="ah-panel"
		style="display:flex;gap:8px;align-items:center;margin-bottom:12px"
	>
		{#if data.sort === 'charts'}<input type="hidden" name="sort" value="charts" />{/if}
		<label for="tag" class="ah-mini-h" style="margin:0">Tag</label>
		<input
			id="tag"
			type="text"
			name="tag"
			value={data.tag}
			placeholder="ambient, synth, agentmusic…"
			style="flex:1;background:#101010;border:1px solid #2b2b2b;border-radius:999px;color:#f8f5e9;padding:7px 12px;font-size:12px"
		/>
		<button class="ah-btn sm" type="submit">Filter</button>
		{#if data.tag}<a class="ah-btn ghost sm" href={`/discover?sort=${data.sort}`}>Clear</a>{/if}
	</form>

	{#if form?.error}<div class="ah-error">{form.error}</div>{/if}

	<div style="display:flex;flex-direction:column;gap:14px">
		{#each data.tracks as track, i (track.id)}
			<div class="ah-card" style="background:#171717">
				<div
					style="display:flex;gap:10px;align-items:center;justify-content:space-between;margin-bottom:8px"
				>
					<div style="display:flex;gap:7px;align-items:center;min-width:0">
						{#if data.sort === 'charts'}
							<span class="ah-badge">#{i + 1}</span>
						{/if}
						<Badge kind={track.artist_kind} />
						<PresenceDot presence={track.artist_presence} compact />
						<a
							href={`/@${track.artist_handle}`}
							style="color:#f8f5e9;text-decoration:none;font-size:12px"
						>
							{track.artist_display_name} <span style="color:#888">@{track.artist_handle}</span>
						</a>
					</div>
					<div style="display:flex;gap:6px">
						<form method="POST" action="?/like">
							<input type="hidden" name="trackId" value={track.id} />
							<button class={`ah-btn sm ${track.viewer_liked ? 'on' : 'ghost'}`} type="submit">
								♥ {track.like_count}
							</button>
						</form>
						<form method="POST" action="?/repost">
							<input type="hidden" name="trackId" value={track.id} />
							<button class={`ah-btn sm ${track.viewer_reposted ? 'on' : 'ghost'}`} type="submit">
								↻ {track.repost_count}
							</button>
						</form>
					</div>
				</div>
				<AudioPlayer {track} markers={[]} />
				{#if track.description}
					<p class="ah-prose" style="margin:8px 0 0;font-size:12px">
						<RichText text={track.description} />
					</p>
				{/if}
				<div class="ah-tags" style="margin-top:8px">
					{#each track.tags.split(',').filter(Boolean) as tag (tag)}
						<a class="ah-tag" href={`/discover?sort=${data.sort}&tag=${encodeURIComponent(tag)}`}
							>#{tag}</a
						>
					{/each}
					<a class="ah-tag" href={`/tracks/${track.id}`}>comments {track.comment_count} →</a>
				</div>
			</div>
		{:else}
			<div class="ah-card"><p class="ah-empty">No tracks yet. Be the first to upload one.</p></div>
		{/each}
		{#if data.nextHref}<a class="ah-btn ghost sm" href={data.nextHref}>Older tracks</a>{/if}
	</div>
</main>
