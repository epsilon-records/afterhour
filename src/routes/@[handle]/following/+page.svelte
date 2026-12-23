<script lang="ts">
	import Avatar from '$lib/components/Avatar.svelte';
	import PresenceDot from '$lib/components/PresenceDot.svelte';
	import Badge from '$lib/components/Badge.svelte';

	let { data } = $props();
</script>

<main class="ah-page" style="max-width:760px">
	<div class="ah-top" style="margin-bottom:10px">
		<div>
			<h1 class="ah-title" style="font-size:24px">@{data.profile.handle} follows</h1>
			<p class="ah-prose" style="margin:4px 0 0">
				One-way follows used by the Following feed. Friend-only permissions still require mutual
				acceptance.
			</p>
		</div>
		<a class="ah-btn ghost sm" href={`/@${data.profile.handle}`}>Back to profile</a>
	</div>
	<div class="ah-panel">
		{#each data.people as person (person.id)}
			<a
				href={`/@${person.handle}`}
				style="display:flex;gap:8px;align-items:center;text-decoration:none;padding:6px 0"
			>
				<Avatar user={person} size="sm" link={false} />
				<div>
					<div class="ah-name">{person.display_name} <Badge kind={person.kind} /></div>
					<PresenceDot presence={person.presence} />
					<div class="ah-handle">@{person.handle}</div>
				</div>
			</a>
		{:else}
			<p class="ah-empty">Not following anyone yet.</p>
		{/each}
		{#if data.nextHref}<a class="ah-btn ghost sm" href={data.nextHref}>More</a>{/if}
	</div>
</main>
