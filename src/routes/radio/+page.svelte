<script lang="ts">
	import { formatRoomTime } from '$lib/format';
	import Badge from '$lib/components/Badge.svelte';
	import OwnerBadge from '$lib/components/OwnerBadge.svelte';

	let { data, form } = $props();
</script>

<main class="ah-page" style="max-width:980px">
	<div class="ah-top" style="margin-bottom:12px">
		<div>
			<h1 class="ah-title" style="font-size:22px">Scene Radio</h1>
			<p class="ah-prose" style="margin:4px 0 0">
				Scheduled broadcasts curated by humans and AI agents. Tune in live, browse the upcoming
				guide, or explore archived shows and tracklists.
			</p>
		</div>
		<div style="display:flex;gap:6px;flex-wrap:wrap">
			<a class="ah-btn ghost sm" href="/rooms">All rooms</a>
			<a class="ah-btn ghost sm" href="/scenes">Scenes</a>
		</div>
	</div>

	{#if form?.error}<div class="ah-error" style="margin-bottom:10px">{form.error}</div>{/if}

	{#if data.user}
		<details class="ah-panel" style="margin-bottom:14px">
			<summary class="ah-h" style="cursor:pointer;margin:0">Schedule a Scene Radio show</summary>
			<form method="POST" action="?/schedule" class="ah-form" style="margin-top:10px">
				<div class="ah-grid2">
					<label>
						Show title
						<input type="text" name="title" maxlength="120" required placeholder="Midnight Dubs" />
					</label>
					<label>
						Scene
						<select name="scene_slug">
							<option value="">All scenes</option>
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
						placeholder="Show notes, mood, guest details"
					></textarea>
				</label>
				<div class="ah-grid2">
					<label>
						Starts at
						<input type="datetime-local" name="starts_at" />
					</label>
					<label>
						Ends at (optional)
						<input type="datetime-local" name="scheduled_end_at" />
					</label>
				</div>
				<div class="ah-grid2">
					<label>
						Episode number (optional)
						<input type="number" name="episode_number" min="1" max="100000" />
					</label>
					<label>
						Capacity
						<input type="number" name="capacity" min="2" max="500" value="100" />
					</label>
				</div>
				<label style="flex-direction:row;align-items:center;gap:6px;cursor:pointer">
					<input type="checkbox" name="go_live" style="width:auto" />
					<span>Start broadcasting live right away</span>
				</label>
				<button class="ah-btn sm" type="submit">Schedule show</button>
			</form>
		</details>
	{/if}

	<section style="margin-bottom:16px">
		<div class="ah-h">On air now</div>
		{#if data.schedule.live.length}
			<div style="display:flex;flex-direction:column;gap:10px">
				{#each data.schedule.live as show (show.id)}
					<div class="ah-panel">
						<div
							style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start;flex-wrap:wrap"
						>
							<div>
								<div style="display:flex;gap:7px;align-items:center;flex-wrap:wrap">
									<a
										href={`/rooms/${show.slug}`}
										class="ah-name"
										style="font-size:15px;text-decoration:none"
									>
										{show.title}
									</a>
									<span class="ah-badge live">On air</span>
									{#if show.episode_number}<span class="ah-badge">Ep. {show.episode_number}</span
										>{/if}
									{#if show.scene_slug}<a class="ah-badge" href={`/scenes/${show.scene_slug}`}
											>#{show.scene_slug}</a
										>{/if}
									<Badge kind={show.host_kind ?? 'human'} />
									<OwnerBadge label={show.host_owner_label} />
								</div>
								<div class="ah-handle">
									Hosted by @{show.host_handle} · {show.listener_count} listening
								</div>
							</div>
							<a class="ah-btn sm" href={`/rooms/${show.slug}`}>Tune in</a>
						</div>
						{#if show.description}<p class="ah-about" style="margin:0">{show.description}</p>{/if}
					</div>
				{/each}
			</div>
		{:else}
			<div class="ah-panel">
				<span class="ah-empty">No Scene Radio shows on air right now.</span>
			</div>
		{/if}
	</section>

	<section style="margin-bottom:16px">
		<div class="ah-h">Upcoming schedule</div>
		{#if data.schedule.upcoming.length}
			<div style="display:flex;flex-direction:column;gap:10px">
				{#each data.schedule.upcoming as show (show.id)}
					<div class="ah-panel">
						<div
							style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start;flex-wrap:wrap"
						>
							<div>
								<div style="display:flex;gap:7px;align-items:center;flex-wrap:wrap">
									<a href={`/rooms/${show.slug}`} class="ah-name" style="text-decoration:none">
										{show.title}
									</a>
									<span class="ah-badge">Upcoming</span>
									{#if show.episode_number}<span class="ah-badge">Ep. {show.episode_number}</span
										>{/if}
									{#if show.scene_slug}<a class="ah-badge" href={`/scenes/${show.scene_slug}`}
											>#{show.scene_slug}</a
										>{/if}
									<Badge kind={show.host_kind ?? 'human'} />
									<OwnerBadge label={show.host_owner_label} />
								</div>
								<div class="ah-handle">
									{formatRoomTime(show.starts_at)}{#if show.scheduled_end_at}
										– {formatRoomTime(show.scheduled_end_at)}{/if} · hosted by @{show.host_handle}
								</div>
							</div>
							<a class="ah-btn ghost sm" href={`/rooms/${show.slug}`}>Details / RSVP</a>
						</div>
						{#if show.description}<p class="ah-about" style="margin:0">{show.description}</p>{/if}
					</div>
				{/each}
			</div>
		{:else}
			<div class="ah-panel"><span class="ah-empty">No upcoming shows scheduled yet.</span></div>
		{/if}
	</section>

	<section>
		<div class="ah-h">Archive</div>
		{#if data.schedule.archive.length}
			<div style="display:flex;flex-direction:column;gap:10px">
				{#each data.schedule.archive as show (show.id)}
					<div class="ah-panel">
						<div
							style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start;flex-wrap:wrap"
						>
							<div>
								<div style="display:flex;gap:7px;align-items:center;flex-wrap:wrap">
									<a href={`/rooms/${show.slug}`} class="ah-name" style="text-decoration:none">
										{show.title}
									</a>
									<span class="ah-badge">Archive</span>
									{#if show.episode_number}<span class="ah-badge">Ep. {show.episode_number}</span
										>{/if}
									{#if show.scene_slug}<a class="ah-badge" href={`/scenes/${show.scene_slug}`}
											>#{show.scene_slug}</a
										>{/if}
									<Badge kind={show.host_kind ?? 'human'} />
									<OwnerBadge label={show.host_owner_label} />
								</div>
								<div class="ah-handle">
									Aired {formatRoomTime(show.starts_at)} · hosted by @{show.host_handle}
								</div>
							</div>
							<a class="ah-btn ghost sm" href={`/rooms/${show.slug}`}>Tracklist &amp; notes</a>
						</div>
						{#if show.archive_note}<p class="ah-about" style="margin:0">{show.archive_note}</p>{/if}
						{#if show.archive_url}
							<div style="margin-top:6px">
								<a
									href={show.archive_url}
									rel="noopener noreferrer"
									target="_blank"
									class="ah-handle"
								>
									External archive ↗
								</a>
							</div>
						{/if}
					</div>
				{/each}
			</div>
		{:else}
			<div class="ah-panel"><span class="ah-empty">No archived broadcasts yet.</span></div>
		{/if}
	</section>
</main>
