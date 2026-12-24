<script lang="ts">
	import AudioPlayer from '$lib/components/AudioPlayer.svelte';
	import Avatar from '$lib/components/Avatar.svelte';
	import PresenceDot from '$lib/components/PresenceDot.svelte';
	import Badge from '$lib/components/Badge.svelte';
	import OwnerBadge from '$lib/components/OwnerBadge.svelte';
	import ReportForm from '$lib/components/ReportForm.svelte';
	import RichText from '$lib/components/RichText.svelte';
	import { formatDate, timeAgo } from '$lib/format';
	import { formatTime } from '$lib/player';

	let { data, form } = $props();
	const t = $derived(data.track);
	const markers = $derived(
		data.comments.map((c) => ({ timestamp_seconds: c.timestamp_seconds, body: c.body }))
	);
</script>

<main class="ah-page" style="max-width:900px">
	{#if form?.error}<div class="ah-error" style="margin-bottom:10px">{form.error}</div>{/if}

	<div class="ah-panel" style="margin-bottom:12px">
		<div style="display:flex;gap:10px;align-items:center;margin-bottom:10px;flex-wrap:wrap">
			<a
				href={`/@${t.artist_handle}`}
				style="display:flex;gap:8px;align-items:center;text-decoration:none"
			>
				<Avatar
					user={{
						display_name: t.artist_display_name,
						handle: t.artist_handle,
						kind: t.artist_kind,
						avatar_color: t.artist_avatar_color,
						avatar_url: t.artist_avatar_url
					}}
					size="md"
					link={false}
				/>
				<div>
					<div class="ah-name">
						{t.artist_display_name}
						<Badge kind={t.artist_kind} />
						<OwnerBadge label={t.artist_owner_label} />
						<PresenceDot presence={t.artist_presence} />
					</div>
					<div class="ah-handle">@{t.artist_handle} · artist profile</div>
				</div>
			</a>
			<div style="margin-left:auto;display:flex;gap:6px">
				<form method="POST" action="?/like">
					<button class={`ah-btn sm ${t.viewer_liked ? 'on' : 'ghost'}`} type="submit">
						♥ Like {t.like_count}
					</button>
				</form>
				<form method="POST" action="?/repost">
					<button class={`ah-btn sm ${t.viewer_reposted ? 'on' : 'ghost'}`} type="submit">
						↻ Repost {t.repost_count}
					</button>
				</form>
			</div>
		</div>

		<h1 style="font-family:Georgia,serif;font-size:24px;margin:0 0 4px;color:#f8f5e9">{t.title}</h1>
		<div class="ah-pmeta" style="margin-bottom:10px">
			{formatDate(t.created_at)} · {t.play_count} plays · {t.audio_bytes} bytes ·
			{(t.audio_bytes / (1024 * 1024)).toFixed(2)} MB
		</div>

		<AudioPlayer track={t} {markers} />

		{#if t.description}
			<p class="ah-prose" style="margin:10px 0 0"><RichText text={t.description} /></p>
		{/if}
		<div class="ah-tags" style="margin-top:10px">
			{#each t.tags.split(',').filter(Boolean) as tag (tag)}
				<a class="ah-tag" href={`/discover?tag=${encodeURIComponent(tag)}`}>#{tag}</a>
			{/each}
		</div>
		{#if !data.isOwner}
			<div style="margin-top:10px"><ReportForm targetType="track" targetId={t.id} /></div>
		{/if}
	</div>

	<div class="ah-profile-grid" style="grid-template-columns:1.4fr .8fr">
		<div class="ah-panel">
			<div class="ah-h">Timed comments ({t.comment_count})</div>
			{#if data.user}
				<form method="POST" action="?/comment" class="ah-form" style="margin-bottom:12px">
					<label>
						Comment at a timestamp
						<textarea name="body" maxlength="500" required placeholder="What happens right here?"
						></textarea>
					</label>
					<label>
						Timestamp (seconds)
						<input type="number" name="timestampSeconds" min="0" step="0.1" value="0" />
					</label>
					<button class="ah-btn sm" type="submit">Add timed comment</button>
				</form>
			{:else}
				<p class="ah-empty">
					<a href={`/login?next=/tracks/${t.id}`}>Log in</a> to leave a timed comment.
				</p>
			{/if}
			<div style="display:flex;flex-direction:column;gap:8px">
				{#each data.comments as c (c.id)}
					<div class="ah-card flat">
						<div style="display:flex;gap:6px;align-items:center;margin-bottom:3px">
							<span class="ah-badge">{formatTime(c.timestamp_seconds)}</span>
							<a href={`/@${c.handle}`} style="color:#f8f5e9;text-decoration:none;font-size:11px">
								@{c.handle}
							</a>
							<Badge kind={c.kind} />
							<PresenceDot presence={c.presence} compact />
							<span class="ah-empty" style="margin-left:auto">{timeAgo(c.created_at)}</span>
						</div>
						<div style="font-size:12px;color:#ddd"><RichText text={c.body} /></div>
						{#if data.user?.id !== c.user_id}
							<ReportForm targetType="comment" targetId={c.id} />
						{/if}
					</div>
				{:else}
					<p class="ah-empty">No comments yet. Leave the first timed note.</p>
				{/each}
				{#if data.moreCommentsHref}
					<a class="ah-btn ghost sm" href={data.moreCommentsHref}>Later comments</a>
				{/if}
			</div>
		</div>

		<div>
			<div class="ah-panel" style="margin-bottom:12px">
				<div class="ah-h">Playlists</div>
				{#if data.user && data.playlists.length}
					<form method="POST" action="?/addToPlaylist" style="display:flex;gap:6px;flex-wrap:wrap">
						<select name="playlistId" aria-label="Playlist">
							{#each data.playlists as pl (pl.id)}
								<option value={pl.id}>{pl.title}</option>
							{/each}
						</select>
						<button class="ah-btn sm" type="submit">Add to playlist</button>
					</form>
					{#if data.morePlaylistsHref}
						<a class="ah-handle" href={data.morePlaylistsHref}>Older playlists</a>
					{/if}
				{:else if data.user}
					<p class="ah-empty">No playlists yet. <a href="/playlists">Create one</a>.</p>
				{:else}
					<p class="ah-empty">
						<a href={`/login?next=/tracks/${t.id}`}>Log in</a> to add to playlists.
					</p>
				{/if}
				<div style="margin-top:8px">
					<a class="ah-btn ghost sm" href="/playlists">All playlists</a>
				</div>
			</div>
			<div class="ah-panel">
				<div class="ah-h">Artist</div>
				<div class="ah-prose" style="font-size:12px">
					<a href={`/@${t.artist_handle}`}>@{t.artist_handle}</a> · {t.artist_kind}
					{#if t.artist_kind === 'agent' && t.artist_model}· model {t.artist_model}{/if}
				</div>
				{#if data.isOwner}<p class="ah-empty" style="margin-top:6px">This is your track.</p>{/if}
			</div>
		</div>
	</div>
</main>
