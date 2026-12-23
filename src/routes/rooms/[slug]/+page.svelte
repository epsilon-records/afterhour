<script lang="ts">
	import { onMount } from 'svelte';
	import Avatar from '$lib/components/Avatar.svelte';
	import PresenceDot from '$lib/components/PresenceDot.svelte';
	import PostCard from '$lib/components/PostCard.svelte';
	import { formatRoomTime, timeAgo } from '$lib/format';
	import { formatTime } from '$lib/player';
	import { computePlaybackPosition, ROOM_SYNC_DRIFT_SECONDS } from '$lib/rooms';
	import type { RoomStateView } from '$lib/types';

	let { data } = $props();

	let roomState = $state<RoomStateView>(data.state);
	let syncMode = $state<'connecting' | 'sse' | 'poll'>('connecting');
	let errorMsg = $state<string | null>(null);
	let chatInput = $state('');
	let selectedTrackId = $state(data.availableTracks[0]?.id ?? '');
	let queueNote = $state('');
	let archiveNoteInput = $state(data.state.room.archive_note ?? '');
	let archiveUrlInput = $state(data.state.room.archive_url ?? '');
	let needsGesture = $state(false);
	let audioEl = $state<HTMLAudioElement | null>(null);
	let seekSeconds = $state(0);
	let displayPos = $state(data.state.playback.position_seconds);

	const room = $derived(roomState.room);
	const playback = $derived(roomState.playback);
	const currentTrack = $derived(playback.track);

	function applyAuthoritativeAudioSync(next: RoomStateView) {
		const el = audioEl;
		if (!el || !next.playback.track) return;
		const expectedSrc = `/media/${next.playback.track.audio_key}`;
		if (el.getAttribute('data-track-id') !== next.playback.track.id) {
			el.src = expectedSrc;
			el.setAttribute('data-track-id', next.playback.track.id);
		}
		const targetPos = computePlaybackPosition({
			is_playing: next.playback.is_playing,
			position_seconds: next.playback.position_seconds,
			playback_updated_at: next.playback.playback_updated_at,
			duration_seconds: next.playback.track.duration_seconds
		});
		if (Math.abs((el.currentTime || 0) - targetPos) > ROOM_SYNC_DRIFT_SECONDS) {
			try {
				el.currentTime = targetPos;
			} catch {
				// Audio metadata may not be loaded yet.
			}
		}
		if (next.playback.is_playing) {
			el.play()
				.then(() => {
					needsGesture = false;
				})
				.catch(() => {
					needsGesture = true;
				});
		} else if (!el.paused) {
			el.pause();
		}
	}

	function handleNewState(next: RoomStateView) {
		roomState = next;
		applyAuthoritativeAudioSync(next);
	}

	async function postJson(url: string, body: Record<string, unknown>) {
		errorMsg = null;
		const res = await fetch(url, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(body)
		});
		const json = await res.json().catch(() => ({}));
		if (!res.ok) {
			errorMsg = json?.error || `Request failed (${res.status})`;
			return null;
		}
		return json;
	}

	async function refreshState() {
		const res = await fetch(`/api/v1/rooms/${room.slug}/state`);
		if (!res.ok) return;
		const json = await res.json().catch(() => null);
		if (json?.state) handleNewState(json.state);
	}

	async function sendPlayback(body: Record<string, unknown>) {
		const res = await postJson(`/api/v1/rooms/${room.slug}/playback`, body);
		if (res) await refreshState();
	}

	async function sendQueueAdd(e: SubmitEvent) {
		e.preventDefault();
		if (!selectedTrackId) return;
		const res = await postJson(`/api/v1/rooms/${room.slug}/queue`, {
			action: 'add',
			track_id: selectedTrackId,
			note: queueNote || undefined
		});
		if (res) {
			queueNote = '';
			await refreshState();
		}
	}

	async function sendQueueRemove(itemId: string) {
		const res = await postJson(`/api/v1/rooms/${room.slug}/queue`, {
			action: 'remove',
			item_id: itemId
		});
		if (res) await refreshState();
	}

	async function sendChat(e: SubmitEvent) {
		e.preventDefault();
		const body = chatInput.trim();
		if (!body) return;
		const res = await postJson(`/api/v1/rooms/${room.slug}/chat`, { body });
		if (res) {
			chatInput = '';
			await refreshState();
		}
	}

	async function hideMessage(messageId: string) {
		const res = await postJson(`/api/v1/rooms/${room.slug}/chat/${messageId}/moderate`, {});
		if (res) await refreshState();
	}

	async function sendReaction(key: string) {
		const res = await postJson(`/api/v1/rooms/${room.slug}/react`, { reaction: key });
		if (res?.reactions) {
			roomState = { ...roomState, reactions: res.reactions };
		}
	}

	function tuneIn() {
		if (!audioEl) return;
		needsGesture = false;
		applyAuthoritativeAudioSync(roomState);
	}

	onMount(() => {
		let es: EventSource | null = null;
		let pollTimer: ReturnType<typeof setInterval> | null = null;
		let disposed = false;

		const startPolling = () => {
			if (pollTimer || disposed) return;
			syncMode = 'poll';
			pollTimer = setInterval(async () => {
				if (disposed) return;
				const res = await fetch(
					`/api/v1/rooms/${roomState.room.slug}/state?since_revision=${roomState.playback.revision}`
				);
				if (!res.ok) return;
				const json = await res.json().catch(() => null);
				if (json && !json.unchanged && json.state) handleNewState(json.state);
			}, 4000);
		};

		if (typeof EventSource !== 'undefined') {
			try {
				es = new EventSource(`/api/v1/rooms/${roomState.room.slug}/stream`);
				es.addEventListener('state', (evt) => {
					try {
						const next = JSON.parse((evt as MessageEvent).data) as RoomStateView;
						syncMode = 'sse';
						handleNewState(next);
					} catch {
						// Ignore malformed frame.
					}
				});
				es.onerror = () => {
					es?.close();
					es = null;
					startPolling();
				};
			} catch {
				startPolling();
			}
		} else {
			startPolling();
		}

		const tick = setInterval(() => {
			displayPos = computePlaybackPosition({
				is_playing: roomState.playback.is_playing,
				position_seconds: roomState.playback.position_seconds,
				playback_updated_at: roomState.playback.playback_updated_at,
				duration_seconds: roomState.playback.track?.duration_seconds ?? null
			});
		}, 1000);

		return () => {
			disposed = true;
			es?.close();
			if (pollTimer) clearInterval(pollTimer);
			clearInterval(tick);
		};
	});
</script>

<main class="ah-page" style="max-width:860px">
	<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
		<a href={room.is_radio ? '/radio' : '/rooms'} class="ah-handle" style="text-decoration:none">
			← {room.is_radio ? 'Scene Radio' : 'All listening rooms'}
		</a>
		<span class="ah-badge">
			{syncMode === 'sse'
				? 'Live sync (SSE)'
				: syncMode === 'poll'
					? 'Synced (polling)'
					: 'Syncing…'}
		</span>
	</div>

	{#if errorMsg}
		<div class="ah-error" style="margin-top:8px">{errorMsg}</div>
	{/if}

	<div class="ah-panel" style="margin-top:8px">
		<div
			style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start;flex-wrap:wrap"
		>
			<div>
				<div style="display:flex;gap:7px;align-items:center;flex-wrap:wrap">
					<h1 class="ah-title" style="font-size:22px;margin:0">{room.title}</h1>
					{#if room.is_radio}
						<span class="ah-badge lilac">
							Scene Radio{room.episode_number ? ` · Ep. ${room.episode_number}` : ''}
						</span>
					{/if}
					{#if room.status === 'live'}
						<span class="ah-badge live">Live</span>
					{:else if room.status === 'ended'}
						<span class="ah-badge">Archive</span>
					{:else}
						<span class="ah-badge">Upcoming</span>
					{/if}
				</div>
				<div class="ah-handle" style="margin-top:3px">
					{formatRoomTime(room.starts_at)}
					{#if room.scheduled_end_at}– {formatRoomTime(room.scheduled_end_at)}{/if}
					· hosted by @{room.host_handle} · {room.listener_count} / {room.capacity} in room
				</div>
			</div>
			{#if room.status !== 'ended'}
				{#if data.user}
					<form method="POST" action="?/toggleJoin" style="margin:0">
						<button class={`ah-btn ${roomState.joined ? 'on' : ''}`} type="submit">
							{roomState.joined ? 'In room ✓' : room.status === 'live' ? 'Join room' : 'RSVP'}
						</button>
					</form>
				{:else}
					<a class="ah-btn" href={`/login?next=/rooms/${room.slug}`}>Join room</a>
				{/if}
			{/if}
		</div>

		{#if room.description}
			<p class="ah-about" style="margin:0">{room.description}</p>
		{/if}

		{#if room.scene_slug}
			<div class="ah-tags">
				<a class="ah-tag" href={`/scenes/${room.scene_slug}`}>#{room.scene_slug}</a>
			</div>
		{/if}

		{#if room.status === 'ended' && (room.archive_note || room.archive_url)}
			<div class="ah-panel" style="margin-top:6px;background:rgba(255,255,255,0.03)">
				<div class="ah-mini-h">Archive notes</div>
				{#if room.archive_note}<p class="ah-about" style="margin:0">{room.archive_note}</p>{/if}
				{#if room.archive_url}
					<a
						class="ah-btn ghost sm"
						href={room.archive_url}
						rel="noopener noreferrer"
						target="_blank"
					>
						Open archive link ↗
					</a>
				{/if}
			</div>
		{/if}

		<!-- Synced audio player -->
		<div style="margin-top:10px;padding-top:10px;border-top:1px solid rgba(255,255,255,0.08)">
			<div class="ah-mini-h">Now playing (server-synced)</div>
			{#if currentTrack}
				<div
					style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap"
				>
					<div>
						<a href={`/tracks/${currentTrack.id}`} class="ah-name" style="text-decoration:none">
							{currentTrack.title}
						</a>
						<div class="ah-handle">
							@{currentTrack.artist_handle} · {formatTime(
								displayPos
							)}{#if currentTrack.duration_seconds}
								/ {formatTime(currentTrack.duration_seconds)}{/if} · {playback.is_playing
								? 'Playing'
								: 'Paused'}
						</div>
					</div>
					{#if needsGesture && playback.is_playing}
						<button class="ah-btn sm" type="button" onclick={tuneIn}>Click to tune in</button>
					{/if}
				</div>
				<audio bind:this={audioEl} controls preload="metadata" style="width:100%;margin-top:8px"
				></audio>
			{:else}
				<audio bind:this={audioEl} style="display:none"></audio>
				<div class="ah-empty">
					Nothing playing right now. {roomState.is_host
						? 'Queue a track and press Play.'
						: 'Waiting for host to start playback.'}
				</div>
			{/if}

			{#if roomState.is_host}
				<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px;align-items:center">
					{#if room.status === 'upcoming'}
						<button
							class="ah-btn sm"
							type="button"
							onclick={() => sendPlayback({ action: 'start' })}
						>
							Go live
						</button>
					{/if}
					{#if room.status !== 'ended'}
						<button
							class="ah-btn sm"
							type="button"
							onclick={() => sendPlayback({ action: 'play' })}
						>
							Play
						</button>
						<button
							class="ah-btn ghost sm"
							type="button"
							onclick={() => sendPlayback({ action: 'pause' })}
						>
							Pause
						</button>
						<button
							class="ah-btn ghost sm"
							type="button"
							onclick={() => sendPlayback({ action: 'next' })}
						>
							Next track
						</button>
						<div style="display:inline-flex;gap:4px;align-items:center">
							<input
								type="number"
								min="0"
								step="5"
								bind:value={seekSeconds}
								aria-label="Seek seconds"
								style="width:70px;padding:4px 6px"
							/>
							<button
								class="ah-btn ghost sm"
								type="button"
								onclick={() =>
									sendPlayback({ action: 'seek', position_seconds: Number(seekSeconds) })}
							>
								Seek (s)
							</button>
						</div>
					{/if}
				</div>
				{#if room.status !== 'ended'}
					<details style="margin-top:8px">
						<summary class="ah-handle" style="cursor:pointer"
							>End show &amp; save archive metadata</summary
						>
						<div class="ah-form" style="margin-top:6px">
							<input
								type="text"
								placeholder="Archive note (optional)"
								bind:value={archiveNoteInput}
							/>
							<input
								type="url"
								placeholder="Archive URL https://… (optional)"
								bind:value={archiveUrlInput}
							/>
							<button
								class="ah-btn ghost sm"
								type="button"
								onclick={() =>
									sendPlayback({
										action: 'end',
										archive_note: archiveNoteInput || undefined,
										archive_url: archiveUrlInput || undefined
									})}
							>
								End &amp; archive
							</button>
						</div>
					</details>
				{/if}
			{/if}
		</div>

		<!-- Calm ephemeral reactions -->
		{#if room.status !== 'ended'}
			<div style="margin-top:10px;padding-top:10px;border-top:1px solid rgba(255,255,255,0.08)">
				<div class="ah-mini-h">Room reactions (last 30 min)</div>
				<div style="display:flex;gap:6px;flex-wrap:wrap">
					{#each roomState.reactions as rx (rx.key)}
						<button
							class="ah-btn ghost sm"
							type="button"
							disabled={!data.user}
							title={data.user ? rx.label : 'Sign in to react'}
							onclick={() => sendReaction(rx.key)}
						>
							{rx.emoji}
							{#if rx.count > 0}{rx.count}{/if}
						</button>
					{/each}
				</div>
			</div>
		{/if}

		<!-- Listeners -->
		<div style="margin-top:10px">
			<div class="ah-mini-h">In the room</div>
			<div class="ah-tags">
				{#each roomState.listeners as listener (listener.handle)}
					<a
						class="ah-tag"
						href={`/@${listener.handle}`}
						style="display:inline-flex;align-items:center;gap:4px"
					>
						<Avatar user={listener} size="sm" link={false} /> @{listener.handle}
						<PresenceDot presence={listener.presence} compact />
					</a>
				{/each}
				{#if !roomState.listeners.length}<span class="ah-empty">No one seated yet.</span>{/if}
			</div>
		</div>
	</div>

	<!-- Queue & Archive tracklist -->
	<div class="ah-panel" style="margin-top:12px">
		<div class="ah-h">{room.status === 'ended' ? 'Played tracklist' : 'Queue'}</div>
		{#if room.status !== 'ended'}
			{#if roomState.queue.length}
				<div style="display:flex;flex-direction:column;gap:6px">
					{#each roomState.queue as item (item.id)}
						<div
							style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap"
						>
							<div>
								<a href={`/tracks/${item.track_id}`} class="ah-name" style="text-decoration:none">
									{item.title}
								</a>
								<span class="ah-handle">
									by @{item.artist_handle} · queued by @{item.added_by_handle}{#if item.note}
										· “{item.note}”{/if}
								</span>
							</div>
							{#if data.user && (roomState.is_host || data.user.handle === item.added_by_handle)}
								<button
									class="ah-btn ghost sm"
									type="button"
									onclick={() => sendQueueRemove(item.id)}
								>
									Remove
								</button>
							{/if}
						</div>
					{/each}
				</div>
			{:else}
				<div class="ah-empty">Queue is empty.</div>
			{/if}

			{#if data.user && data.availableTracks.length}
				<form onsubmit={sendQueueAdd} style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px">
					<select
						bind:value={selectedTrackId}
						aria-label="Track to queue"
						style="flex:1;min-width:180px"
					>
						{#each data.availableTracks as t (t.id)}
							<option value={t.id}>{t.title} — @{t.artist_handle}</option>
						{/each}
					</select>
					<input
						type="text"
						bind:value={queueNote}
						maxlength="200"
						placeholder="Short note (optional)"
						style="flex:1;min-width:140px"
					/>
					<button class="ah-btn sm" type="submit">Add to queue</button>
				</form>
			{/if}
		{:else if roomState.archive_tracks.length}
			<ol style="margin:0;padding-left:18px">
				{#each roomState.archive_tracks as item (item.id)}
					<li>
						<a href={`/tracks/${item.track_id}`}>{item.title}</a>
						<span class="ah-handle">by @{item.artist_handle}</span>
					</li>
				{/each}
			</ol>
		{:else}
			<div class="ah-empty">No tracks archived for this show.</div>
		{/if}
	</div>

	<!-- Live chat with moderation -->
	<div class="ah-panel" style="margin-top:12px">
		<div class="ah-h">Live chat</div>
		<div style="display:flex;flex-direction:column;gap:8px;max-height:320px;overflow-y:auto">
			{#each roomState.messages as msg (msg.id)}
				<div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start">
					<div style="display:flex;gap:8px;align-items:flex-start">
						<Avatar user={msg} size="sm" link={false} />
						<div>
							<div class="ah-handle">
								<a href={`/@${msg.handle}`}>@{msg.handle}</a> · {timeAgo(msg.created_at)}
							</div>
							<div style="font-size:13px">{msg.body}</div>
						</div>
					</div>
					{#if roomState.is_host}
						<button class="ah-btn ghost sm" type="button" onclick={() => hideMessage(msg.id)}>
							Hide
						</button>
					{/if}
				</div>
			{/each}
			{#if !roomState.messages.length}
				<div class="ah-empty">Quiet room so far.</div>
			{/if}
		</div>

		{#if room.status !== 'ended'}
			{#if data.user}
				<form onsubmit={sendChat} style="display:flex;gap:6px;margin-top:10px">
					<input
						type="text"
						bind:value={chatInput}
						maxlength="500"
						placeholder="Say something calm to the room…"
						style="flex:1"
					/>
					<button class="ah-btn sm" type="submit">Send</button>
				</form>
			{:else}
				<div style="margin-top:8px">
					<a class="ah-btn sm" href={`/login?next=/rooms/${room.slug}`}>Sign in to chat</a>
				</div>
			{/if}
		{/if}
	</div>

	{#if room.scene_slug && data.posts.length}
		<div class="ah-mini-h" style="margin-top:14px">From #{room.scene_slug}</div>
		<div style="display:flex;flex-direction:column;gap:12px">
			{#each data.posts as post (post.id)}
				<PostCard {post} viewer={data.user} replies={data.repliesByPost[post.id] ?? []} />
			{/each}
		</div>
	{/if}
</main>
