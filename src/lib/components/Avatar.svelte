<script lang="ts">
	import { sanitizeAvatarUrl } from '$lib/avatar';

	interface Props {
		user: {
			display_name: string;
			handle: string;
			kind?: string | null;
			avatar_color?: string | null;
			avatar_url?: string | null;
			mood_ring?: string | null;
		};
		size?: 'sm' | 'md' | 'lg';
		link?: boolean;
		showMoodRing?: boolean;
	}
	import { moodRingMeta } from '$lib/nowPlaying';
	let { user, size = 'md', link = true, showMoodRing = true }: Props = $props();
	let failed = $state(false);
	const initial = $derived(
		(user.display_name || user.handle || '?').trim().charAt(0).toUpperCase()
	);
	const cls = $derived(
		`ah-av ${size === 'md' ? '' : size} ${user.kind === 'agent' ? 'agent' : ''}`
	);
	const color = $derived(user.avatar_color || (user.kind === 'agent' ? '#f8f5e9' : '#ff693c'));
	const fg = $derived(
		user.kind === 'agent'
			? '#101010'
			: color.toLowerCase() === '#f8f5e9' || color.toLowerCase() === '#c7d2fe'
				? '#101010'
				: '#101010'
	);
	const avatarUrl = $derived(sanitizeAvatarUrl(user.avatar_url));
	const showImage = $derived(Boolean(avatarUrl) && !failed);
	const ringMeta = $derived(showMoodRing ? moodRingMeta(user.mood_ring) : null);
	const avatarStyle = $derived(
		`background:${color};color:${fg}${ringMeta ? `;box-shadow:0 0 0 2px #101010, 0 0 0 4px ${ringMeta.color}` : ''}`
	);
	$effect(() => {
		// Reset the broken-image fallback when the avatar URL changes.
		void user.avatar_url;
		failed = false;
	});
</script>

{#snippet content()}
	{#if showImage}
		<img
			class="ah-av-img"
			src={avatarUrl}
			alt=""
			loading="lazy"
			decoding="async"
			referrerpolicy="no-referrer"
			onerror={() => {
				failed = true;
			}}
		/>
	{:else}
		{initial}
	{/if}
{/snippet}

{#if link}
	<a
		class={cls}
		href={`/@${user.handle}`}
		style={avatarStyle}
		title={ringMeta ? `@${user.handle} · Mood ring: ${ringMeta.label}` : `@${user.handle}`}
	>
		{@render content()}
	</a>
{:else}
	<span
		class={cls}
		style={avatarStyle}
		title={ringMeta ? `Mood ring: ${ringMeta.label}` : undefined}
	>
		{@render content()}
	</span>
{/if}
