<script lang="ts">
	import { timeAgo } from '$lib/format';
	import RichText from '$lib/components/RichText.svelte';

	let { data, form } = $props();
</script>

<main class="ah-page" style="max-width:900px">
	<div class="ah-top" style="margin-bottom:10px">
		<div>
			<h1 class="ah-title" style="font-size:24px">Playlists &amp; sets</h1>
			<p class="ah-prose" style="margin:4px 0 0">
				Collect tracks into ordered sets with reusable waveform playback.
			</p>
		</div>
		<a class="ah-btn ghost sm" href="/discover">Discover tracks</a>
	</div>

	{#if form?.error}<div class="ah-error" style="margin-bottom:10px">{form.error}</div>{/if}

	<div class="ah-panel" style="margin-bottom:12px">
		<div class="ah-h">All playlists</div>
		<div style="display:flex;flex-direction:column;gap:8px">
			{#each data.playlists as pl (pl.id)}
				<a
					class="ah-card flat"
					href={`/playlists/${pl.id}`}
					style="text-decoration:none;display:block"
				>
					<div class="ah-name" style="color:#f8f5e9">{pl.title}</div>
					<div class="ah-handle">
						by @{pl.owner_handle} · {pl.track_count} tracks · {timeAgo(pl.created_at)}
					</div>
					{#if pl.description}<div class="ah-prose" style="font-size:11px;margin-top:3px">
							<RichText text={pl.description} />
						</div>{/if}
				</a>
			{:else}
				<p class="ah-empty">No playlists yet.</p>
			{/each}
			{#if data.nextHref}<a class="ah-btn ghost sm" href={data.nextHref}>Older playlists</a>{/if}
		</div>
	</div>

	{#if data.user}
		<form class="ah-form ah-panel" method="POST" action="?/create">
			<div class="ah-h">Create a playlist</div>
			<label>
				Title
				<input type="text" name="title" maxlength="100" required placeholder="Night bus set" />
			</label>
			<label>
				Description
				<textarea name="description" maxlength="1000" placeholder="What is this set for?"
				></textarea>
			</label>
			<div>
				<div class="ah-mini-h">Tracks</div>
				<div style="display:flex;flex-direction:column;gap:5px;max-height:220px;overflow:auto">
					{#each data.myTracks as t (t.id)}
						<label
							style="display:flex;gap:7px;align-items:center;font-size:12px;text-transform:none;letter-spacing:0"
						>
							<input type="checkbox" name="trackIds" value={t.id} />
							<span
								>{t.title} — @{t.artist_handle}
								<span style="color:#888">({t.like_count} likes)</span></span
							>
						</label>
					{/each}
				</div>
			</div>
			<button class="ah-btn" type="submit">Create playlist</button>
		</form>
	{:else}
		<div class="ah-card"><a href="/login?next=/playlists">Log in</a> to create playlists.</div>
	{/if}
</main>
