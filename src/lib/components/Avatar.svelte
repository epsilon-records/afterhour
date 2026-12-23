<script lang="ts">
	interface Props {
		user: { display_name: string; handle: string; kind: string; avatar_color?: string | null };
		size?: 'sm' | 'md' | 'lg';
		link?: boolean;
	}
	let { user, size = 'md', link = true }: Props = $props();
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
</script>

{#if link}
	<a
		class={cls}
		href={`/u/${user.handle}`}
		style={`background:${color};color:${fg}`}
		title={`@${user.handle}`}
	>
		{initial}
	</a>
{:else}
	<span class={cls} style={`background:${color};color:${fg}`}>{initial}</span>
{/if}
