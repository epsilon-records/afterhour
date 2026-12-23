<script lang="ts">
	import AudioPlayer from '$lib/components/AudioPlayer.svelte';
	import { timeAgo } from '$lib/format';
	import RichText from '$lib/components/RichText.svelte';

	let { data, form } = $props();
	const pl = $derived(data.playlist);
</script>

<div class="ah-page" style="max-width:900px">
	<div class="ah-top" style="margin-bottom:10px">
		<div>
			<div class="ah-title" style="font-size:24px">{pl.title}</div>
			<p class="ah-prose" style="margin:4px 0 0">
				by <a href={`/u/${pl.owner_handle}`}>@{pl.owner_handle}</a> · {pl.track_count} tracks · {timeAgo(
					pl.created_at
				)}
			</p>
			{#if pl.description}<p class="ah-prose" style="margin:6px 0 0">
					<RichText text={pl.description} />
				</p>{/if}
		</div>
		<a class="ah-btn ghost sm" href="/playlists">All playlists</a>
	</div>

	{#if form?.error}<div class="ah-error" style="margin-bottom:10px">{form.error}</div>{/if}

	{#if data.isOwner}
		<form
			method="POST"
			action="?/addTrack"
			class="ah-panel"
			style="display:flex;gap:8px;align-items:center;margin-bottom:12px"
		>
			<label for="trackId" class="ah-mini-h" style="margin:0">Add track</label>
			<select id="trackId" name="trackId" style="flex:1">
				{#each data.allTracks as t (t.id)}
					<option value={t.id}>{t.title} — @{t.artist_handle}</option>
				{/each}
			</select>
			<button class="ah-btn sm" type="submit">Add</button>
		</form>
	{/if}

	<div style="display:flex;flex-direction:column;gap:12px">
		{#each pl.tracks ?? [] as t, i (t.id)}
			<div>
				<div class="ah-mini-h">#{i + 1}</div>
				<AudioPlayer track={t} />
			</div>
		{:else}
			<div class="ah-card"><p class="ah-empty">This playlist is empty.</p></div>
		{/each}
	</div>
</div>
