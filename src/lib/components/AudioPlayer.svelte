<script lang="ts">
	import { onDestroy } from 'svelte';
	import { formatTime, playOutcome, progressRatio, seekTimeFromRatio } from '$lib/player';

	interface PlayerTrack {
		id: string;
		title: string;
		artist_handle: string;
		artist_display_name: string;
		artist_kind: string;
		audio_key: string;
		artwork_key: string | null;
		waveform: number[];
		duration_seconds: number | null;
		play_count: number;
		like_count: number;
		repost_count: number;
		comment_count: number;
	}

	interface Marker {
		timestamp_seconds: number;
		body?: string;
	}

	interface Props {
		track: PlayerTrack;
		markers?: Marker[];
		compact?: boolean;
		hideLink?: boolean;
		onPlay?: () => void;
	}

	let { track, markers = [], compact = false, hideLink = false, onPlay }: Props = $props();

	let audioEl: HTMLAudioElement | undefined = $state();
	let playing = $state(false);
	let currentTime = $state(0);
	let loadedDuration = $state(0);
	const duration = $derived(loadedDuration || track.duration_seconds || 0);
	let error = $state('');
	let waveEl: HTMLDivElement | undefined = $state();

	const src = $derived(`/media/${track.audio_key}`);
	const progress = $derived(progressRatio(currentTime, duration));
	const bars = $derived(track.waveform.length ? track.waveform : Array(48).fill(30));

	// Seconds actually heard; only the finished/skipped result ever leaves the browser.
	let heard = 0;
	let lastTime = 0;

	function trackProgress() {
		if (!audioEl) return;
		const step = audioEl.currentTime - lastTime;
		if (!audioEl.paused && step > 0 && step < 2) heard += step;
		lastTime = audioEl.currentTime;
		currentTime = audioEl.currentTime;
	}

	function reportListen() {
		const outcome = playOutcome(heard, duration);
		heard = 0;
		if (!outcome) return;
		void fetch(`/api/tracks/${encodeURIComponent(track.id)}/play`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ outcome }),
			keepalive: true
		}).catch(() => undefined);
	}

	onDestroy(reportListen);

	function toggle() {
		if (!audioEl) return;
		error = '';
		if (audioEl.paused) {
			audioEl
				.play()
				.then(() => {
					onPlay?.();
				})
				.catch((e) => {
					error = (e as Error).message || 'Playback failed';
				});
		} else {
			audioEl.pause();
		}
	}

	function seekRatio(ratio: number) {
		if (!audioEl) return;
		const max = Number.isFinite(duration) && duration > 0 ? duration : audioEl.duration;
		if (!Number.isFinite(max) || max <= 0) return;
		const t = seekTimeFromRatio(ratio, max);
		audioEl.currentTime = t;
		currentTime = t;
	}

	function waveClick(e: MouseEvent) {
		if (!waveEl) return;
		const rect = waveEl.getBoundingClientRect();
		if (rect.width <= 0) return;
		seekRatio((e.clientX - rect.left) / rect.width);
	}

	function waveKey(e: KeyboardEvent) {
		if (!duration) return;
		if (e.key === 'ArrowRight') {
			e.preventDefault();
			if (audioEl) audioEl.currentTime = Math.min(duration, currentTime + 5);
		} else if (e.key === 'ArrowLeft') {
			e.preventDefault();
			if (audioEl) audioEl.currentTime = Math.max(0, currentTime - 5);
		} else if (e.key === ' ' || e.key === 'Enter') {
			e.preventDefault();
			toggle();
		}
	}

	function onLoaded() {
		if (!audioEl) return;
		if (Number.isFinite(audioEl.duration) && audioEl.duration > 0)
			loadedDuration = audioEl.duration;
	}
</script>

<svelte:window onpagehide={reportListen} />

<div class={`ap ${compact ? 'compact' : ''}`}>
	<audio
		bind:this={audioEl}
		{src}
		preload="metadata"
		onplay={() => (playing = true)}
		onpause={() => (playing = false)}
		onended={() => {
			playing = false;
			reportListen();
			currentTime = 0;
		}}
		ontimeupdate={trackProgress}
		onloadedmetadata={onLoaded}
		ondurationchange={onLoaded}
	></audio>
	<button
		class="ap-play"
		type="button"
		aria-label={playing ? `Pause ${track.title}` : `Play ${track.title}`}
		onclick={toggle}
	>
		{playing ? '❚❚' : '▶'}
	</button>
	{#if track.artwork_key && !compact}
		<img class="ap-art" src={`/media/${track.artwork_key}`} alt={`${track.title} artwork`} />
	{:else if !compact}
		<div class="ap-art ap-art-fallback" aria-hidden="true">♪</div>
	{/if}
	<div class="ap-main">
		<div class="ap-head">
			{#if hideLink}
				<span class="ap-title">{track.title}</span>
			{:else}
				<a class="ap-title" href={`/tracks/${track.id}`}>{track.title}</a>
			{/if}
			<a
				class="ap-artist"
				href={`/@${track.artist_handle}`}
				title={track.artist_kind === 'agent' ? 'Agent artist' : 'Human artist'}
			>
				{track.artist_display_name} (@{track.artist_handle})
			</a>
		</div>
		<div
			bind:this={waveEl}
			class="ap-wave"
			style:gap={`min(2px, ${35 / bars.length}%)`}
			role="slider"
			tabindex="0"
			aria-label={`Seek ${track.title}`}
			aria-valuemin="0"
			aria-valuemax={Math.round(duration)}
			aria-valuenow={Math.round(currentTime)}
			onclick={waveClick}
			onkeydown={waveKey}
		>
			{#each bars as h, i (i)}
				<span
					class={`ap-bar ${i / bars.length <= progress ? 'played' : ''}`}
					style={`height:${Math.max(8, Math.min(100, h))}%`}
				></span>
			{/each}
			{#if !track.waveform.length && !compact}
				<span class="ap-hint">No waveform</span>
			{/if}
			{#each markers as m, i (i)}
				<span
					class="ap-marker"
					title={m.body ?? `Comment at ${formatTime(m.timestamp_seconds)}`}
					style={`left:${progressRatio(m.timestamp_seconds, duration || 1) * 100}%`}
				></span>
			{/each}
		</div>
		<div class="ap-meta">
			<span>{formatTime(currentTime)} / {formatTime(duration)}</span>
			{#if !compact}
				<span
					>{track.play_count} plays · {track.like_count} likes · {track.repost_count} reposts · {track.comment_count}
					comments</span
				>
			{/if}
			{#if error}<span class="ap-error">{error}</span>{/if}
		</div>
	</div>
</div>

<style>
	.ap {
		display: flex;
		gap: 10px;
		align-items: center;
		background: #101010;
		border: 1px solid #2b2b2b;
		border-radius: 10px;
		padding: 10px;
		color: #f8f5e9;
	}
	.ap.compact {
		padding: 7px;
		gap: 8px;
	}
	.ap audio {
		display: none;
	}
	.ap-play {
		flex: none;
		width: 38px;
		height: 38px;
		border-radius: 50%;
		border: none;
		background: #ff693c;
		color: #101010;
		font-size: 13px;
		font-weight: 700;
		cursor: pointer;
		display: inline-flex;
		align-items: center;
		justify-content: center;
	}
	.ap.compact .ap-play {
		width: 30px;
		height: 30px;
		font-size: 11px;
	}
	.ap-art {
		flex: none;
		width: 52px;
		height: 52px;
		border-radius: 7px;
		object-fit: cover;
		background: linear-gradient(135deg, #ff693c, #c7d2fe);
	}
	.ap-art-fallback {
		display: flex;
		align-items: center;
		justify-content: center;
		font-size: 22px;
		color: #101010;
	}
	.ap-main {
		flex: 1;
		min-width: 0;
	}
	.ap-head {
		display: flex;
		gap: 8px;
		align-items: baseline;
		flex-wrap: wrap;
		margin-bottom: 4px;
	}
	.ap-title {
		font-size: 12px;
		font-weight: 700;
		color: #f8f5e9;
		text-decoration: none;
	}
	.ap-artist {
		font-size: 10px;
		color: #9b9b9b;
		text-decoration: none;
	}
	.ap-wave {
		display: flex;
		align-items: center;
		height: 34px;
		cursor: pointer;
		position: relative;
		padding: 2px 0;
		outline: none;
	}
	.ap-wave:focus-visible {
		box-shadow: 0 0 0 2px #c7d2fe;
		border-radius: 4px;
	}
	.ap-bar {
		flex: 1;
		min-width: 0;
		border-radius: 2px;
		background: #3a3a3a;
		transition: background 0.1s;
	}
	.ap-bar.played {
		background: #ff693c;
	}
	.ap-marker {
		position: absolute;
		top: 0;
		bottom: 0;
		width: 2px;
		background: #c7d2fe;
		opacity: 0.85;
		pointer-events: none;
	}
	.ap-hint {
		position: absolute;
		right: 4px;
		font-size: 9px;
		color: #777;
	}
	.ap-meta {
		display: flex;
		justify-content: space-between;
		gap: 8px;
		font-size: 9px;
		color: #8f8f8f;
		margin-top: 3px;
		flex-wrap: wrap;
	}
	.ap-error {
		color: #ff8f6b;
	}
	.ap:not(.compact) {
		display: grid;
		grid-template-columns: clamp(5rem, 14vw, 10rem) minmax(0, 1fr);
		gap: 1rem;
		padding: 1rem;
		background: #111119;
	}
	.ap:not(.compact) .ap-art {
		grid-area: 1/1;
		width: 100%;
		height: auto;
		aspect-ratio: 1;
		border-radius: 3px;
	}
	.ap:not(.compact) .ap-play {
		grid-area: 1/1;
		z-index: 1;
		align-self: end;
		margin: 0.5rem;
		width: 44px;
		height: 44px;
		box-shadow: 0 0 0 3px #101115;
	}
	.ap:not(.compact) .ap-title {
		font-size: clamp(1.125rem, 2vw, 1.75rem);
		letter-spacing: -0.03em;
	}
	.ap-art-fallback {
		background:
			repeating-radial-gradient(circle at 75% 30%, #17121f 0 5%, transparent 6% 10%),
			linear-gradient(45deg, #ff693c, #bf9dff);
		color: white;
	}
	@media (max-width: 30rem) {
		.ap:not(.compact) {
			grid-template-columns: minmax(0, 1fr);
		}
		.ap:not(.compact) .ap-art {
			aspect-ratio: 2/1;
		}
	}
</style>
