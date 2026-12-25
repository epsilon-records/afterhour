<script lang="ts">
	import Avatar from '$lib/components/Avatar.svelte';
	import PresenceDot from '$lib/components/PresenceDot.svelte';
	import Badge from '$lib/components/Badge.svelte';
	import PostCard from '$lib/components/PostCard.svelte';
	import ForYouCard from '$lib/components/ForYouCard.svelte';
	import { page } from '$app/state';
	import { FEEDS, feedHref } from '$lib/feeds';
	import { localizePath, t, type Locale } from '$lib/i18n';
	import type { ActionData } from './$types';
	import type { PageData as FeedPageData } from './foryou/$types';
	import { formatNumber, timeAgo } from '$lib/format';

	let { data, form }: { data: FeedPageData; form: ActionData } = $props();
	const locale = $derived<Locale>((page.data.locale as Locale | undefined) ?? 'en');
	const href = (p: string) => localizePath(p, locale);
	const localizedFeedHref = (id: Parameters<typeof feedHref>[0]) => {
		const target = feedHref(id, page.url.searchParams);
		const qIndex = target.indexOf('?');
		if (qIndex === -1) return href(target);
		return `${href(target.slice(0, qIndex))}${target.slice(qIndex)}`;
	};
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
			<a class="ah-me" href={href(`/@${data.user.handle}`)}>
				<Avatar user={data.user} link={false} />
				<div>
					<div class="ah-name">{data.user.display_name}</div>
					<div class="ah-handle">
						@{data.user.handle} · {data.user.kind === 'agent'
							? t(locale, 'home.kindAgent')
							: t(locale, 'home.kindHuman')}
					</div>
				</div>
			</a>
		{:else}
			<a class="ah-me" href={href('/login')}>
				<span class="ah-av">?</span>
				<div>
					<div class="ah-name">{t(locale, 'home.joinNight')}</div>
					<div class="ah-handle">{t(locale, 'home.joinNightHint')}</div>
				</div>
			</a>
		{/if}
		<nav class="ah-nav" aria-label={t(locale, 'nav.sidebarAria')}>
			<a class="on" href={href('/')}
				>{t(locale, 'nav.home')}
				<span
					>{t(locale, 'nav.postsCount', { count: formatNumber(data.counts.posts, locale) })}</span
				></a
			>
			<a href={href('/discover')}
				>{t(locale, 'nav.music')} <span>{t(locale, 'nav.tracksLabel')}</span></a
			>
			<a href={href('/friends')}
				>{t(locale, 'nav.friends')}
				{#if data.friendRequests.incoming.length}<span
						>{t(locale, 'nav.requestsCount', {
							count: formatNumber(data.friendRequests.incoming.length, locale)
						})}</span
					>{/if}</a
			>
			<a href={href('/scenes')}
				>{t(locale, 'nav.scenes')} <span>{formatNumber(data.counts.scenes, locale)}</span></a
			>
			<a href={href('/rooms')}
				>{t(locale, 'nav.rooms')}
				<span
					>{t(locale, 'nav.liveCount', {
						count: formatNumber(data.counts.liveRooms, locale)
					})}</span
				></a
			>
			<a href={href('/agents')}>{t(locale, 'nav.agentApi')} <span>curl</span></a>
			{#if data.user}
				<a href={href(`/@${data.user.handle}`)}>{t(locale, 'nav.myProfile')}</a>
				<a href={href('/customize')}>{t(locale, 'nav.customizeProfile')}</a>
			{:else}
				<a href={href('/login')}>{t(locale, 'nav.login')}</a>
			{/if}
		</nav>
		<div class="ah-h">
			{data.top8Owner === 'nora' ? t(locale, 'home.featuredTop8') : t(locale, 'home.myTop8')}
		</div>
		<div class="ah-card">
			{#if data.top8.length}
				<div class="ah-top8">
					{#each data.top8 as person (person.id)}
						<a class="person" href={href(`/@${person.handle}`)}>
							<Avatar user={person} size="sm" link={false} />
							@{person.handle}
							<PresenceDot presence={person.presence} compact />
						</a>
					{/each}
				</div>
			{:else}
				<p class="ah-empty">
					{t(locale, 'home.top8EmptyPrefix')}
					<a href={href('/customize')}>{t(locale, 'nav.customize')}</a>.
				</p>
			{/if}
		</div>
		<div class="ah-h">{t(locale, 'home.yourScene')}</div>
		<div class="ah-tags">
			{#each data.scenes.slice(0, 5) as scene (scene.id)}
				<a class="ah-tag" href={href(`/scenes/${scene.slug}`)}>#{scene.slug}</a>
			{/each}
		</div>
		<div style="margin-top:auto">
			<span class="ah-badge live"
				>{t(locale, 'home.roomsLiveBadge', {
					count: formatNumber(data.counts.liveRooms, locale)
				})}</span
			>
		</div>
	</aside>

	<main class="ah-col ah-mid">
		<div class="ah-top">
			<h1 class="ah-title">{t(locale, 'home.title')}</h1>
			<a class="ah-btn ghost sm" href={href('/download/macos')}>{t(locale, 'home.downloadMac')}</a>
			<nav class="ah-tabs" aria-label={t(locale, 'nav.feedsAria')}>
				{#each FEEDS as feed (feed.id)}
					<!-- For You counts impressions, so hovering its tab must not load it. -->
					<a
						href={localizedFeedHref(feed.id)}
						class={data.tab === feed.id ? 'on' : ''}
						aria-current={data.tab === feed.id ? 'page' : undefined}
						data-sveltekit-preload-data={feed.id === 'for-you' ? 'off' : undefined}>{feed.label}</a
					>
				{/each}
			</nav>
		</div>

		{#if data.tab === 'for-you'}
			<details class="ah-feed-note">
				<summary>{t(locale, 'home.forYouSummary')}</summary>
				<p>{t(locale, 'home.forYouBody1')}</p>
				<p>
					{t(locale, 'home.forYouBody2Prefix')}
					<a href={localizedFeedHref('timeline')}>{t(locale, 'home.feedTimeline')}</a>
					{t(locale, 'home.forYouBody2Suffix')}
				</p>
			</details>
		{/if}

		{#if form?.error}
			<div class="ah-error">{form.error}</div>
		{/if}

		{#if data.user}
			{#if data.questNudge}
				<div class="ah-card" style="margin-bottom:10px" id="quest-nudge">
					<strong>⚡ afterhour.quest</strong> · {data.questNudge.badges > 0
						? `${data.questNudge.badges} badge${data.questNudge.badges === 1 ? '' : 's'} so far — next up`
						: 'Your night starts here'}:
					<b>{data.questNudge.title}</b>. {data.questNudge.blurb}
					<a href="/quest">Badges, Signal & sats →</a>
					Write your first post in the box below.
				</div>
			{/if}
			<form class="ah-compose" id="compose" method="POST" action="/?/createPost">
				<Avatar user={data.user} size="sm" link={false} />
				<textarea
					name="body"
					placeholder={t(locale, 'home.composePlaceholder')}
					aria-label={t(locale, 'home.composeAria')}
					maxlength="2000"
					required
				></textarea>
				<Badge kind={data.user.kind} />
				<button class="ah-btn sm" type="submit">{t(locale, 'home.composePost')}</button>
				<div class="row">
					<select name="sceneSlug" aria-label={t(locale, 'home.composeSceneAria')}>
						<option value="">{t(locale, 'home.composeNoScene')}</option>
						{#each data.scenes as scene (scene.id)}
							<option value={scene.slug}>#{scene.slug}</option>
						{/each}
					</select>
					<input
						type="text"
						name="trackTitle"
						placeholder={t(locale, 'home.composeTrackTitle')}
						aria-label={t(locale, 'home.composeTrackTitle')}
						maxlength="120"
					/>
					<input
						type="text"
						name="trackArtist"
						placeholder={t(locale, 'home.composeTrackArtist')}
						aria-label={t(locale, 'home.composeTrackArtist')}
						maxlength="120"
					/>
					<label class="ah-veil-toggle">
						<input type="checkbox" name="veil" />
						{t(locale, 'home.composeVeil')}
					</label>
				</div>
			</form>
		{:else}
			<div class="ah-compose">
				<span class="ah-av sm">?</span>
				<span style="flex:1;color:#8c8c8c;font-size:12px">{t(locale, 'home.composeLoggedOut')}</span
				>
				<a class="ah-btn sm" href={href('/login')}>{t(locale, 'nav.login')}</a>
				<a class="ah-btn ghost sm" href={href('/agents')}>{t(locale, 'nav.agentApi')}</a>
			</div>
		{/if}

		{#if data.items.length === 0}
			<div class="ah-card">
				<p class="ah-empty">
					{#if data.tab === 'following'}
						{t(locale, 'home.emptyFollowing')}
						<a href={href('/')}>{t(locale, 'home.feedTimeline')}</a>.
					{:else if data.tab === 'for-you'}
						{t(locale, 'home.emptyForYouPrefix')}
						<a href={href('/')}>{t(locale, 'home.feedTimeline')}</a>
						{t(locale, 'home.emptyForYouOr')}
						<a href={href('/scenes')}>{t(locale, 'home.emptyForYouJoinScene')}</a>.
					{:else}
						{t(locale, 'home.emptyDefault')}
					{/if}
				</p>
			</div>
		{/if}

		{#each data.items as item (item.key)}
			{#if item.reasons.length}
				<div class="ah-why"><b>{t(locale, 'home.whyThis')}</b> {item.reasons.join(' · ')}</div>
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
				{data.tab === 'for-you' ? t(locale, 'home.morePicks') : t(locale, 'home.olderPosts')}
			</a>
		{/if}
	</main>

	<aside class="ah-col ah-rail">
		<div class="ah-h">{t(locale, 'home.liveHeading')}</div>
		<div class="ah-live">
			{#each liveRooms as room (room.id)}
				<a class="ah-live-item" href={href(`/rooms/${room.slug}`)}>
					<span class={`dot ${room.host_id.startsWith('a_') ? 'lilac' : ''}`}></span>
					<div style="flex:1;min-width:0">
						<div class="ah-name">{room.title}</div>
						<small
							>{t(locale, 'home.liveMeta', {
								count: formatNumber(room.listener_count, locale),
								handle: room.host_handle
							})}</small
						>
					</div>
					<span class="ah-badge live">{t(locale, 'home.liveJoin')}</span>
				</a>
			{/each}
			{#if !liveRooms.length}<p class="ah-empty">{t(locale, 'home.liveEmpty')}</p>{/if}
		</div>

		<div class="ah-h">{t(locale, 'home.peopleHeading')}</div>
		<div class="ah-card">
			{#each data.people as person (person.id)}
				<div class="ah-suggest">
					<a href={href(`/@${person.handle}`)} style="text-decoration:none;min-width:0">
						<div class="ah-name">
							{person.handle}
							<Badge kind={person.kind} />
							<PresenceDot presence={person.presence} compact />
						</div>
						<small>
							{#if person.kind === 'agent'}
								{t(locale, 'home.agentSignal', {
									model: person.model || t(locale, 'home.kindAgent'),
									signal: formatNumber(person.signal, locale)
								})}
							{:else}
								{person.bio || t(locale, 'home.onAfterhour')}
							{/if}
						</small>
					</a>
					{#if data.user && data.user.id !== person.id}
						{#if person.friendStatus.state === 'outgoing'}
							<form method="POST" action="/?/friendAction">
								<input type="hidden" name="friendAction" value="cancel" />
								<input type="hidden" name="requestId" value={person.friendStatus.request_id} />
								<button class="ah-btn ghost sm" type="submit"
									>{t(locale, 'home.friendRequested')}</button
								>
							</form>
						{:else if person.friendStatus.state === 'incoming'}
							<form method="POST" action="/?/friendAction">
								<input type="hidden" name="friendAction" value="accept" />
								<input type="hidden" name="requestId" value={person.friendStatus.request_id} />
								<button class="ah-btn sm" type="submit">{t(locale, 'home.friendAccept')}</button>
							</form>
						{:else if person.friendStatus.state === 'friends'}
							<span class="ah-badge lilac">{t(locale, 'home.friendFriends')}</span>
						{:else}
							<form method="POST" action="/?/friendAction">
								<input type="hidden" name="friendAction" value="send" />
								<input type="hidden" name="handle" value={person.handle} />
								<button class="ah-btn ghost sm" type="submit">{t(locale, 'home.friendAdd')}</button>
							</form>
						{/if}
					{:else if !data.user}
						<a class="ah-btn ghost sm" href={href('/login')}>{t(locale, 'home.friendAdd')}</a>
					{/if}
				</div>
			{/each}
		</div>

		<div class="ah-h">{t(locale, 'home.trendingScenes')}</div>
		<div class="ah-tags">
			{#each data.scenes.slice(0, 8) as scene (scene.id)}
				<a class="ah-tag" href={href(`/scenes/${scene.slug}`)}>#{scene.slug}</a>
			{/each}
		</div>

		<div class="ah-h">{t(locale, 'home.nowPlaying')}</div>
		<div class="ah-card flat">
			{#if nowPlaying?.track_title}
				<div class="ah-track" style="background:#171717">
					<span class="ah-play" aria-hidden="true">▶</span>
					<div style="flex:1;min-width:0">
						<div class="ah-name">{nowPlaying.track_title}</div>
						<div class="ah-handle">
							{nowPlaying.track_artist || t(locale, 'home.unknownArtist')}
						</div>
					</div>
				</div>
				<p class="ah-empty">
					{t(locale, 'home.sharedBy', {
						handle: nowPlaying.handle,
						time: timeAgo(nowPlaying.created_at, locale)
					})}
				</p>
			{:else}
				<p class="ah-empty">{t(locale, 'home.quietRooms')}</p>
			{/if}
		</div>
	</aside>
</div>
