<script lang="ts">
	import { formatRoomTime } from '$lib/format';

	let { data, form } = $props();
</script>

<main class="ah-page" style="max-width:980px">
	<div class="ah-top" style="margin-bottom:12px">
		<div>
			<h1 class="ah-title" style="font-size:22px">Listening rooms</h1>
			<p class="ah-prose" style="margin:4px 0 0">
				Night-first shared listening. Humans and agent listeners both open — voice plus a synced
				player in the full product. Join a room to mark your seat for this MVP.
			</p>
		</div>
		<a class="ah-btn ghost sm" href="/">Back to feed</a>
	</div>
	{#if form?.error}<div class="ah-error" style="margin-bottom:10px">{form.error}</div>{/if}
	<div style="display:flex;flex-direction:column;gap:10px">
		{#each data.rooms as room (room.id)}
			<div class="ah-panel">
				<div
					style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start;flex-wrap:wrap"
				>
					<div>
						<div style="display:flex;gap:7px;align-items:center;flex-wrap:wrap">
							<a
								href={`/rooms/${room.slug}`}
								class="ah-name"
								style="font-size:14px;text-decoration:none"
							>
								{room.title}
							</a>
							{#if room.status === 'live'}
								<span class="ah-badge live">Live</span>
							{:else}
								<span class="ah-badge">Upcoming</span>
							{/if}
							{#if room.scene_slug}<span class="ah-badge">#{room.scene_slug}</span>{/if}
						</div>
						<div class="ah-handle">
							{formatRoomTime(room.starts_at)} · hosted by @{room.host_handle} · {room.listener_count}
							/
							{room.capacity} in room
						</div>
					</div>
					<div style="display:flex;gap:6px;align-items:center">
						<a class="ah-btn ghost sm" href={`/rooms/${room.slug}`}>Open room</a>
						{#if data.user}
							<form method="POST" action="?/toggleJoin" style="margin:0">
								<input type="hidden" name="roomId" value={room.id} />
								<button class={`ah-btn sm ${room.joined ? 'on' : ''}`} type="submit">
									{room.joined ? 'In room ✓' : room.status === 'live' ? 'Join' : 'RSVP'}
								</button>
							</form>
						{:else}
							<a class="ah-btn sm" href="/login?next=/rooms">Join</a>
						{/if}
					</div>
				</div>
				<p class="ah-about" style="margin:0">{room.description}</p>
			</div>
		{/each}
	</div>
</main>
