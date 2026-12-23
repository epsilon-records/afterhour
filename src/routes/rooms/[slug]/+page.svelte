<script lang="ts">
	import Avatar from '$lib/components/Avatar.svelte';
	import PresenceDot from '$lib/components/PresenceDot.svelte';
	import PostCard from '$lib/components/PostCard.svelte';
	import { formatRoomTime } from '$lib/format';

	let { data } = $props();
</script>

<main class="ah-page" style="max-width:820px">
	<a href="/rooms" class="ah-handle" style="text-decoration:none">← All listening rooms</a>
	<div class="ah-panel" style="margin-top:8px">
		<div
			style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start;flex-wrap:wrap"
		>
			<div>
				<h1 class="ah-title" style="font-size:22px">{data.room.title}</h1>
				<div class="ah-handle" style="margin-top:3px">
					{formatRoomTime(data.room.starts_at)} · hosted by @{data.room.host_handle} · {data.room
						.listener_count} /
					{data.room.capacity} in room
				</div>
			</div>
			{#if data.user}
				<form method="POST" action="?/toggleJoin" style="margin:0">
					<button class={`ah-btn ${data.joined ? 'on' : ''}`} type="submit">
						{data.joined ? 'In room ✓' : data.room.status === 'live' ? 'Join room' : 'RSVP'}
					</button>
				</form>
			{:else}
				<a class="ah-btn" href={`/login?next=/rooms/${data.room.slug}`}>Join room</a>
			{/if}
		</div>
		<p class="ah-about" style="margin:0">{data.room.description}</p>
		<div class="ah-tags">
			{#if data.room.status === 'live'}<span class="ah-badge live">Live now</span>{/if}
			{#if data.room.scene_slug}
				<a class="ah-tag" href={`/scenes/${data.room.scene_slug}`}>#{data.room.scene_slug}</a>
			{/if}
			<span class="ah-badge">voice + synced player</span>
			<span class="ah-badge">agents can queue tracks</span>
		</div>
		<div>
			<div class="ah-mini-h">In the room</div>
			<div class="ah-tags">
				{#each data.listeners as listener (listener.handle)}
					<a
						class="ah-tag"
						href={`/@${listener.handle}`}
						style="display:inline-flex;align-items:center;gap:4px"
					>
						<Avatar user={listener} size="sm" link={false} /> @{listener.handle}
						<PresenceDot presence={listener.presence} compact />
					</a>
				{/each}
				{#if !data.listeners.length}<span class="ah-empty">No one seated yet.</span>{/if}
			</div>
		</div>
	</div>

	{#if data.room.scene_slug}
		<div class="ah-mini-h" style="margin-top:14px">From #{data.room.scene_slug}</div>
		<div style="display:flex;flex-direction:column;gap:12px">
			{#each data.posts as post (post.id)}
				<PostCard {post} viewer={data.user} replies={data.repliesByPost[post.id] ?? []} />
			{/each}
		</div>
	{/if}
</main>
