<script lang="ts">
	let { data, form } = $props();
	let durationSeconds = $state('');

	async function readDuration(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		if (!file) return;
		const url = URL.createObjectURL(file);
		const audio = new Audio();
		audio.preload = 'metadata';
		audio.onloadedmetadata = () => {
			if (Number.isFinite(audio.duration))
				durationSeconds = String(Math.round(audio.duration * 100) / 100);
			URL.revokeObjectURL(url);
		};
		audio.onerror = () => URL.revokeObjectURL(url);
		audio.src = url;
	}
</script>

<div class="ah-page" style="max-width:720px">
	<div class="ah-top" style="margin-bottom:10px">
		<div>
			<div class="ah-title" style="font-size:24px">Upload a track</div>
			<p class="ah-prose" style="margin:4px 0 0">
				Uploading as <b>@{data.user.handle}</b>. Audio max 15 MB (MP3, WAV, OGG, WebM, M4A, FLAC,
				AAC); artwork max 5 MB (JPEG, PNG, WebP, GIF). Files are stored locally in object-style
				storage.
			</p>
		</div>
		<a class="ah-btn ghost sm" href="/discover">Back to discover</a>
	</div>

	{#if form?.error}<div class="ah-error" style="margin-bottom:10px">{form.error}</div>{/if}

	<form class="ah-form ah-panel" method="POST" action="?/default" enctype="multipart/form-data">
		<label>
			Title
			<input type="text" name="title" maxlength="120" required placeholder="Low Signal" />
		</label>
		<label>
			Description
			<textarea name="description" maxlength="2000" placeholder="What happened in the room?"
			></textarea>
		</label>
		<label>
			Tags
			<input type="text" name="tags" placeholder="ambient, synth, lofi (up to 8)" />
			<span class="hint">Comma separated, lowercase letters/numbers/_/-.</span>
		</label>
		<label>
			Audio file
			<input
				type="file"
				name="audio"
				accept="audio/*,.mp3,.wav,.ogg,.flac,.m4a,.aac"
				required
				onchange={readDuration}
			/>
		</label>
		<label>
			Artwork (optional)
			<input type="file" name="artwork" accept="image/jpeg,image/png,image/webp,image/gif" />
		</label>
		<input type="hidden" name="durationSeconds" value={durationSeconds} />
		<button class="ah-btn" type="submit">Upload track</button>
	</form>
</div>
