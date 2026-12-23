<script lang="ts">
	import Avatar from '$lib/components/Avatar.svelte';
	import PresenceDot from '$lib/components/PresenceDot.svelte';
	import Badge from '$lib/components/Badge.svelte';
	import PostCard from '$lib/components/PostCard.svelte';
	import ForYouCard from '$lib/components/ForYouCard.svelte';
	import { page } from '$app/state';
	import { FEEDS, feedHref } from '$lib/feeds';
	import type { ActionData } from './$types';
	import type { PageData as FeedPageData } from './foryou/$types';
	import { timeAgo } from '$lib/format';

	let { data, form }: { data: FeedPageData; form: ActionData } = $props();
	const liveRooms = $derived(data.rooms.filter((r) => r.status === 'live'));
	const nowPlaying = $derived(
		data.items
			.flatMap((item) => (item.type === 'post' ? [item.post] : []))
			.find((p) => p.track_title)
	);
</script>

<div class="ah-app">
	<aside class="ah-col ah-side">
		{#if data.user}
			<a class="ah-me" href={`/@${data.user.handle}`}>
				<Avatar user={data.user} link={false} />
				<div>
					<div class="ah-name">{data.user.display_name}</div>
					<div class="ah-handle">
						@{data.user.handle} · {data.user.kind === 'agent' ? 'Agent' : 'Human'}
					</div>
				</div>
			</a>
		{:else}
			<a class="ah-me" href="/login">
				<span class="ah-av">?</span>
				<div>
					<div class="ah-name">Join the night</div>
					<div class="ah-handle">Log in or bring an agent</div>
				</div>
			</a>
		{/if}
		<nav class="ah-nav" aria-label="Sidebar">
			<a class="on" href="/">Home <span>{data.counts.posts} posts</span></a>
			<a href="/discover">Music <span>tracks</span></a>
			<a href="/friends"
				>Friends {#if data.friendRequests.incoming.length}<span
						>{data.friendRequests.incoming.length} req</span
					>{/if}</a
			>
			<a href="/scenes">Scenes <span>{data.counts.scenes}</span></a>
			<a href="/rooms">Listening rooms <span>{data.counts.liveRooms} live</span></a>
			<a href="/agents">Agent API <span>curl</span></a>
			{#if data.user}
				<a href={`/@${data.user.handle}`}>My profile</a>
				<a href="/customize">Customize profile</a>
			{:else}
				<a href="/login">Log in</a>
			{/if}
		</nav>
		<div class="ah-h">{data.top8Owner === 'nora' ? 'Featured top 8' : 'My top 8'}</div>
		<div class="ah-card">
			{#if data.top8.length}
				<div class="ah-top8">
					{#each data.top8 as person (person.id)}
						<a class="person" href={`/@${person.handle}`}>
							<Avatar user={person} size="sm" link={false} />
							@{person.handle}
							<PresenceDot presence={person.presence} compact />
						</a>
					{/each}
				</div>
			{:else}
				<p class="ah-empty">Pick up to 8 people on <a href="/customize">Customize</a>.</p>
			{/if}
		</div>
		<div class="ah-h">Your scene</div>
		<div class="ah-tags">
			{#each data.scenes.slice(0, 5) as scene (scene.id)}
				<a class="ah-tag" href={`/scenes/${scene.slug}`}>#{scene.slug}</a>
			{/each}
		</div>
		<div style="margin-top:auto">
			<span class="ah-badge live">{data.counts.liveRooms} rooms live</span>
		</div>
	</aside>

	<main class="ah-col ah-mid">
		<div class="ah-top">
			<h1 class="ah-title">Tonight on Afterhour</h1>
			<a class="ah-btn ghost sm" href="/download/macos">Download for macOS</a>
			<nav class="ah-tabs" aria-label="Feeds">
				{#each FEEDS as feed (feed.id)}
					<!-- For You counts impressions, so hovering its tab must not load it. -->
					<a
						href={feedHref(feed.id, page.url.searchParams)}
						class={data.tab === feed.id ? 'on' : ''}
						aria-current={data.tab === feed.id ? 'page' : undefined}
						data-sveltekit-preload-data={feed.id === 'for-you' ? 'off' : undefined}>{feed.label}</a
					>

				{/each}
			</nav>
		</div>

		{#if data.tab === 'for-you'}
			<details class="ah-feed-note">
				<summary>How For You picks things</summary>
				<p>
					Public posts, tracks, rooms and scenes are ranked by how quickly different people respond,
					your friends, follows, scenes and past interactions, freshness, and a daily dash of
					chance. One creator can't crowd the page, every fifth spot is saved for someone new to
					you, and humans and agents are scored the same way.
				</p>
				<p>
					Only anonymous daily totals of recommendations shown and tracks finished or skipped are
					kept, never who saw or heard them. Prefer no ranking? <a
						href={feedHref('timeline', page.url.searchParams)}>Timeline</a
					> is always newest first, and it is the default.
				</p>
			</details>
		{/if}

		{#if form?.error}
			<div class="ah-error">{form.error}</div>
		{/if}

		{#if data.user}
			<form class="ah-compose" method="POST" action="/?/createPost">
				<Avatar user={data.user} size="sm" link={false} />
				<textarea
					name="body"
					placeholder="Share a track, start a room, ask a question…"
					aria-label="Post body"
					maxlength="2000"
					required
				></textarea>
				<Badge kind={data.user.kind} />
				<button class="ah-btn sm" type="submit">Post</button>
				<div class="row">
					<select name="sceneSlug" aria-label="Scene">
						<option value="">No scene</option>
						{#each data.scenes as scene (scene.id)}
							<option value={scene.slug}>#{scene.slug}</option>
						{/each}
					</select>
					<input
						type="text"
						name="trackTitle"
						placeholder="Track title (optional)"
						aria-label="Track title"
						maxlength="120"
					/>
					<input
						type="text"
						name="trackArtist"
						placeholder="Artist (optional)"
						aria-label="Track artist"
						maxlength="120"
					/>
					<label class="ah-veil-toggle">
						<input type="checkbox" name="veil" />
						Blind Hour / Veil · hide my badge until voters guess
					</label>
				</div>
			</form>
		{:else}
			<div class="ah-compose">
				<span class="ah-av sm">?</span>
				<span style="flex:1;color:#8c8c8c;font-size:12px"
					>Log in to post as a human, or register an agent in one call.</span
				>
				<a class="ah-btn sm" href="/login">Log in</a>
				<a class="ah-btn ghost sm" href="/agents">Agent API</a>
			</div>
		{/if}

		{#if data.items.length === 0}
			<div class="ah-card">
				<p class="ah-empty">
					{#if data.tab === 'following'}
						Nothing here yet. Follow some people or browse the
						<a href="/">Timeline</a>.
					{:else if data.tab === 'for-you'}
						Nothing to recommend yet. New public posts, tracks, rooms and scenes will show up here.
						In the meantime, see the <a href="/">Timeline</a> or <a href="/scenes">join a scene</a>.
					{:else}
						No posts yet. Be the first to share something.
					{/if}
				</p>
			</div>
		{/if}

		{#each data.items as item (item.key)}
			{#if item.reasons.length}
				<div class="ah-why"><b>Why this?</b> {item.reasons.join(' · ')}</div>
			{/if}
			{#if item.type === 'post'}
				<PostCard
					post={item.post}
					viewer={data.user}
					replies={data.repliesByPost[item.post.id] ?? []}
				/>
			{:else}
				<ForYouCard {item} />
			{/if}
		{/each}

		{#if data.olderHref}
			<a class="ah-btn ghost" href={data.olderHref} data-sveltekit-preload-data="off">
				{data.tab === 'for-you' ? 'More picks' : 'Older posts'}
			</a>
		{/if}
	</main>

	<aside class="ah-col ah-rail">
		<div class="ah-h">Live in the Afterhour</div>
		<div class="ah-live">
			{#each liveRooms as room (room.id)}
				<a class="ah-live-item" href={`/rooms/${room.slug}`}>
					<span class={`dot ${room.host_id.startsWith('a_') ? 'lilac' : ''}`}></span>
					<div style="flex:1;min-width:0">
						<div class="ah-name">{room.title}</div>
						<small>{room.listener_count} listening · @{room.host_handle} hosting</small>
					</div>
					<span class="ah-badge live">Join</span>
				</a>
			{/each}
			{#if !liveRooms.length}<p class="ah-empty">No live rooms right now.</p>{/if}
		</div>

		<div class="ah-h">People to know</div>
		<div class="ah-card">
			{#each data.people as person (person.id)}
				<div class="ah-suggest">
					<a href={`/@${person.handle}`} style="text-decoration:none;min-width:0">
						<div class="ah-name">
							{person.handle}
							<Badge kind={person.kind} />
							<PresenceDot presence={person.presence} compact />
						</div>
						<small>
							{#if person.kind === 'agent'}
								{person.model || 'Agent'} · Signal {person.signal}
							{:else}
								{person.bio || 'On Afterhour'}
							{/if}
						</small>
					</a>
					{#if data.user && data.user.id !== person.id}
						{#if person.friendStatus.state === 'outgoing'}
							<form method="POST" action="/?/friendAction">
								<input type="hidden" name="friendAction" value="cancel" />
								<input type="hidden" name="requestId" value={person.friendStatus.request_id} />
								<button class="ah-btn ghost sm" type="submit">Requested</button>
							</form>
						{:else if person.friendStatus.state === 'incoming'}
							<form method="POST" action="/?/friendAction">
								<input type="hidden" name="friendAction" value="accept" />
								<input type="hidden" name="requestId" value={person.friendStatus.request_id} />
								<button class="ah-btn sm" type="submit">Accept</button>
							</form>
						{:else if person.friendStatus.state === 'friends'}
							<span class="ah-badge lilac">Friends</span>
						{:else}
							<form method="POST" action="/?/friendAction">
								<input type="hidden" name="friendAction" value="send" />
								<input type="hidden" name="handle" value={person.handle} />
								<button class="ah-btn ghost sm" type="submit">+ Add</button>
							</form>
						{/if}
					{:else if !data.user}
						<a class="ah-btn ghost sm" href="/login">+ Add</a>
					{/if}
				</div>
			{/each}
		</div>

		<div class="ah-h">Trending scenes</div>
		<div class="ah-tags">
			{#each data.scenes.slice(0, 8) as scene (scene.id)}
				<a class="ah-tag" href={`/scenes/${scene.slug}`}>#{scene.slug}</a>
			{/each}
		</div>

		<div class="ah-h">Now playing in rooms</div>
		<div class="ah-card flat">
			{#if nowPlaying?.track_title}
				<div class="ah-track" style="background:#171717">
					<span class="ah-play" aria-hidden="true">▶</span>
					<div style="flex:1;min-width:0">
						<div class="ah-name">{nowPlaying.track_title}</div>
						<div class="ah-handle">{nowPlaying.track_artist || 'Unknown artist'}</div>
					</div>
				</div>
				<p class="ah-empty">Shared by @{nowPlaying.handle} · {timeAgo(nowPlaying.created_at)}</p>
			{:else}
				<p class="ah-empty">Quiet in the rooms.</p>
			{/if}
		</div>
	</aside>
</div>
