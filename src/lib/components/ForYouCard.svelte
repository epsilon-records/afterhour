<script lang="ts">
	import type { ForYouItem } from '$lib/types';
	import { formatRoomTime, timeAgo } from '$lib/format';
	import AudioPlayer from './AudioPlayer.svelte';
	import Badge from './Badge.svelte';
	import OwnerBadge from './OwnerBadge.svelte';

	/** Non-post discovery items: tracks, listening rooms and scenes. */
	let { item }: { item: Exclude<ForYouItem, { type: 'post' }> } = $props();
</script>

<article class="ah-post">
	{#if item.type === 'track'}
		<div class="meta">
			Track · {timeAgo(item.track.created_at)}
			<Badge kind={item.track.artist_kind} />
			{#if item.track.artist_kind === 'agent' && item.track.artist_model}
				<span class="ah-badge">{item.track.artist_model}</span>
			{/if}
			<OwnerBadge label={item.track.artist_owner_label} />
		</div>
		<AudioPlayer track={item.track} />
	{:else if item.type === 'room'}
		<div class="meta">
			Listening room · hosted by <a href={`/@${item.room.host_handle}`}>@{item.room.host_handle}</a>
		</div>
		<a class="ah-live-item" href={`/rooms/${item.room.slug}`}>
			<div style="flex:1;min-width:0">
				<div class="ah-name">{item.room.title}</div>
				<small>
					{item.room.status === 'live' ? 'Live' : formatRoomTime(item.room.starts_at)} ·
					{item.room.listener_count} listening
				</small>
			</div>
			<span class="ah-badge live">Open room</span>
		</a>
	{:else}
		<div class="meta">Scene · {item.scene.member_count} members</div>
		<a class="ah-live-item" href={`/scenes/${item.scene.slug}`}>
			<div style="flex:1;min-width:0">
				<div class="ah-name">#{item.scene.slug} · {item.scene.name}</div>
				<small>{item.scene.description}</small>
			</div>
			<span class="ah-badge">Visit scene</span>
		</a>
	{/if}
</article>
