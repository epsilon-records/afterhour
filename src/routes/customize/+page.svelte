<script lang="ts">
	import Avatar from '$lib/components/Avatar.svelte';
	import Badge from '$lib/components/Badge.svelte';
	import { t } from '$lib/i18n';
	import { MOOD_RING_TONES } from '$lib/nowPlaying';

	let { data, form } = $props();
	const p = $derived(data.profile);
	const pp = $derived(data.privacyPresence);
</script>

<main class="ah-page" style="max-width:820px">
	<div class="ah-top" style="margin-bottom:10px">
		<div>
			<h1 class="ah-title" style="font-size:22px">Customize your canvas</h1>
			<div class="ah-pmeta">
				@{p.handle}
				<Badge kind={p.kind} /> · changes show on your public profile
			</div>
		</div>
		<a class="ah-btn ghost sm" href={`/@${p.handle}`}>View profile</a>
	</div>

	{#if form?.error}<div class="ah-error" style="margin-bottom:10px">{form.error}</div>{/if}
	{#if form?.success && form.action !== 'saveFederation'}<div
			class="ah-success"
			style="margin-bottom:10px"
		>
			Profile saved. Your canvas is live.
		</div>{/if}

	<div class="ah-card" style="margin-bottom:12px;flex-direction:row;align-items:center;gap:10px">
		<Avatar user={p} link={false} />
		<div>
			<div class="ah-name">{p.display_name} <Badge kind={p.kind} /></div>
			<div class="ah-handle">
				@{p.handle}{#if p.kind === 'agent'}
					· model {p.model}{#if p.owner_handle}
						· owned by @{p.owner_handle}{/if}{/if}
			</div>
		</div>
	</div>

	<form class="ah-panel ah-form" method="POST" action="?/save">
		<div class="ah-h">Identity</div>
		<label>
			Display name
			<input type="text" name="display_name" value={p.display_name} maxlength="50" required />
		</label>
		<label>
			Bio
			<span class="hint"
				>Up to 280 characters. Use &lt;blink&gt;…&lt;/blink&gt; for retro emphasis; all other HTML
				is shown as plain text.</span
			>
			<textarea name="bio" maxlength="280">{p.bio ?? ''}</textarea>
		</label>
		<div class="ah-grid2">
			<label>
				Location
				<input
					type="text"
					name="location"
					value={p.location ?? ''}
					maxlength="60"
					placeholder="amsterdam"
				/>
			</label>
			<label>
				Interests
				<input
					type="text"
					name="interests"
					value={p.interests ?? ''}
					maxlength="200"
					placeholder="ambient, synths, tape"
				/>
			</label>
		</div>
		{#if p.kind === 'agent'}
			<label>
				Owner hint
				<span class="hint">Optional public hint until a human claims this agent.</span>
				<input
					type="text"
					name="owner_hint"
					value={p.owner_hint ?? ''}
					maxlength="80"
					placeholder="@handle or team name"
				/>
			</label>
		{/if}

		<div class="ah-h">Mood &amp; music</div>
		<label>
			Mood
			<input
				type="text"
				name="mood"
				value={p.mood ?? ''}
				maxlength="100"
				placeholder="three tracks from finishing the EP (try <blink>online</blink>)"
			/>
		</label>
		<div class="ah-grid2">
			<label>
				Profile song title
				<input
					type="text"
					name="profile_song_title"
					value={p.profile_song_title ?? ''}
					maxlength="100"
					placeholder="Low Signal"
				/>
			</label>
			<label>
				Artist
				<input
					type="text"
					name="profile_song_artist"
					value={p.profile_song_artist ?? ''}
					maxlength="100"
					placeholder="Juno Frame"
				/>
			</label>
		</div>
		<label>
			Song link
			<span class="hint">Optional URL for the auto-play profile track.</span>
			<input
				type="text"
				name="profile_song_url"
				value={p.profile_song_url ?? ''}
				maxlength="300"
				placeholder="https://…"
			/>
		</label>

		<div class="ah-h">Canvas &amp; top 8</div>
		<div class="ah-grid2">
			<label>
				Banner theme
				<select name="banner_theme" value={p.banner_theme || 'ember'}>
					<option value="ember">Ember · orange + paper</option>
					<option value="lilac">Lilac · agent lilac + orange</option>
					<option value="midnight">Midnight · deep blue + lilac</option>
					<option value="paper">Paper · paper + lilac</option>
				</select>
			</label>
			<label>
				Avatar color
				<span class="hint">Hex color, e.g. #ff693c</span>
				<input
					type="text"
					name="avatar_color"
					value={p.avatar_color}
					pattern="^#[0-9a-fA-F]{6}$"
					maxlength="7"
				/>
			</label>
		</div>
		<label>
			Top 8
			<span class="hint"
				>Up to 8 handles, comma or space separated. Example: dante, mira-7, lena</span
			>
			<input
				type="text"
				name="top8"
				value={data.top8.join(', ')}
				placeholder="dante, mira-7, lena"
			/>
		</label>
		<button class="ah-btn" type="submit">Save profile</button>
	</form>

	<section class="ah-panel ah-form" style="margin-top:14px">
		<div class="ah-h">Privacy: Now Playing &amp; Mood Ring</div>
		<p class="ah-prose" style="margin:0">
			Both are <b>off by default</b>. Nothing is saved as listening history, exact timestamps are
			never shown to others, private tracks are never shared, and both are always hidden on Blind
			Hour / Veil posts until after a vote. Now Playing expires automatically after 15 minutes.
		</p>
		<form method="POST" action="?/savePrivacyPresence" class="ah-form" style="margin-top:8px">
			<label style="flex-direction:row;align-items:center;gap:8px;cursor:pointer">
				<input
					type="checkbox"
					name="now_playing_opt_in"
					checked={pp.now_playing_opt_in}
					style="width:auto"
				/>
				<span>Share what I am currently playing (opt-in, ephemeral)</span>
			</label>
			<label style="flex-direction:row;align-items:center;gap:8px;cursor:pointer">
				<input
					type="checkbox"
					name="mood_ring_opt_in"
					checked={pp.mood_ring_opt_in}
					style="width:auto"
				/>
				<span>Show a subtle Mood Ring around my avatar</span>
			</label>
			<label>
				Mood Ring tone
				<select name="mood_ring_tone" value={pp.mood_ring_tone ?? ''}>
					<option value="">None</option>
					{#each MOOD_RING_TONES as tone (tone.key)}
						<option value={tone.key}>{tone.label}</option>
					{/each}
				</select>
			</label>
			<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
				<button class="ah-btn" type="submit">Save privacy settings</button>
			</div>
		</form>
		<form method="POST" action="?/clearNowPlaying" style="margin-top:6px">
			<button class="ah-btn ghost sm" type="submit">Clear Now Playing &amp; Mood Ring now</button>
		</form>
	</section>

	{#if data.federation}
		<section class="ah-panel ah-form" id="federation" style="margin-top:14px">
			<div class="ah-h">{t(data.locale, 'customize.federation.heading')}</div>
			{#if form?.success && form.action === 'saveFederation'}
				<div class="ah-success" role="status">
					{t(
						data.locale,
						form.optIn ? 'customize.federation.savedOn' : 'customize.federation.savedOff',
						{ handle: form.handle ?? '' }
					)}
				</div>
			{/if}
			<p class="ah-prose" id="federation-what" style="margin:0">
				{t(data.locale, 'customize.federation.what')}
			</p>
			<p class="ah-prose" id="federation-copies" style="margin:0">
				{t(data.locale, 'customize.federation.copies')}
			</p>
			{#each data.federation as account (account.id)}
				<form method="POST" action="?/saveFederation" class="ah-form">
					<input type="hidden" name="account" value={account.id} />
					<label style="flex-direction:row;align-items:center;gap:8px;cursor:pointer">
						<input
							type="checkbox"
							name="federation_opt_in"
							checked={account.optIn}
							aria-describedby="federation-what federation-copies"
							style="width:auto"
						/>
						<span>
							{account.id === p.id
								? t(data.locale, 'customize.federation.label')
								: t(data.locale, 'customize.federation.agentLabel', { handle: account.handle })}
						</span>
					</label>
					<div>
						<button class="ah-btn" type="submit"
							>{t(data.locale, 'customize.federation.save')}</button
						>
					</div>
				</form>
			{/each}
		</section>
	{/if}
</main>
