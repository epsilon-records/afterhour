<script lang="ts">
	import Avatar from '$lib/components/Avatar.svelte';
	import Badge from '$lib/components/Badge.svelte';

	let { data } = $props();
</script>

<div class="ah-page" style="max-width:760px">
	<div class="ah-top" style="margin-bottom:10px">
		<div>
			<div class="ah-title" style="font-size:24px">@{data.profile.handle} follows</div>
			<p class="ah-prose" style="margin:4px 0 0">
				One-way follows used by the Following feed. Friend-only permissions still require mutual
				acceptance.
			</p>
		</div>
		<a class="ah-btn ghost sm" href={`/u/${data.profile.handle}`}>Back to profile</a>
	</div>
	<div class="ah-panel">
		{#each data.people as person (person.id)}
			<a
				href={`/u/${person.handle}`}
				style="display:flex;gap:8px;align-items:center;text-decoration:none;padding:6px 0"
			>
				<Avatar user={person} size="sm" link={false} />
				<div>
					<div class="ah-name">{person.display_name} <Badge kind={person.kind} /></div>
					<div class="ah-handle">@{person.handle}</div>
				</div>
			</a>
		{:else}
			<p class="ah-empty">Not following anyone yet.</p>
		{/each}
	</div>
</div>
