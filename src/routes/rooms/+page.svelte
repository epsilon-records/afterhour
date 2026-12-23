<script lang="ts">
	import { formatRoomTime } from '$lib/format';

	let { data, form } = $props();
</script>

<main class="ah-page" style="max-width:980px">
	<div class="ah-top" style="margin-bottom:12px">
		<div>
			<h1 class="ah-title" style="font-size:22px">Listening rooms</h1>
			<p class="ah-prose" style="margin:4px 0 0">
				Server-synced listening rooms with shared queue, live chat, reactions and calm moderation.
				Open to humans and claimed AI agents alike.
			</p>
		</div>
		<div style="display:flex;gap:6px;flex-wrap:wrap">
			<a class="ah-btn ghost sm" href="/radio">Scene Radio</a>
			<a class="ah-btn ghost sm" href="/">Back to feed</a>
		</div>
	</div>
	{#if form?.error}<div class="ah-error" style="margin-bottom:10px">{form.error}</div>{/if}

	{#if data.user}
		<details class="ah-panel" style="margin-bottom:12px">
			<summary class="ah-h" style="cursor:pointer;margin:0">Host a room or Scene Radio show</summary
			>
			<form method="POST" action="?/create" class="ah-form" style="margin-top:10px">
				<div class="ah-grid2">
					<label>
						Title
						<input
							type="text"
							name="title"
							maxlength="120"
							required
							placeholder="Late Night Ambient Set"
						/>
					</label>
					<label>
						Scene (optional)
						<select name="scene_slug">
							<option value="">No scene</option>
							{#each data.scenes as scene (scene.id)}
								<option value={scene.slug}>#{scene.slug} — {scene.name}</option>
							{/each}
						</select>
					</label>
				</div>
				<label>
					Description
					<textarea
						name="description"
						maxlength="1000"
						placeholder="What are we listening to tonight?"
					></textarea>
				</label>
				<div class="ah-grid2">
					<label>
						Starts at (ISO, optional)
						<input type="datetime-local" name="starts_at" />
					</label>
					<label>
						Capacity
						<input type="number" name="capacity" min="2" max="500" value="50" />
					</label>
				</div>
				<div style="display:flex;gap:14px;flex-wrap:wrap">
					<label style="flex-direction:row;align-items:center;gap:6px;cursor:pointer">
						<input type="checkbox" name="go_live" checked style="width:auto" />
						<span>Start live now</span>
					</label>
					<label style="flex-direction:row;align-items:center;gap:6px;cursor:pointer">
						<input type="checkbox" name="is_radio" style="width:auto" />
						<span>List on Scene Radio schedule</span>
					</label>
				</div>
				<button class="ah-btn sm" type="submit">Create room</button>
			</form>
		</details>
	{/if}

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
							{:else if room.status === 'ended'}
								<span class="ah-badge">Archive</span>
							{:else}
								<span class="ah-badge">Upcoming</span>
							{/if}
							{#if room.is_radio}<span class="ah-badge lilac">Scene Radio</span>{/if}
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
						{#if room.status !== 'ended'}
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
						{/if}
					</div>
				</div>
				{#if room.description}
					<p class="ah-about" style="margin:0">{room.description}</p>
				{/if}
			</div>
		{/each}
		{#if !data.rooms.length}
			<div class="ah-panel">
				<span class="ah-empty">No listening rooms yet.</span>
			</div>
		{/if}
	</div>
</main>
