<script lang="ts">
	import type { PostView, ReplyView, SessionUser } from '$lib/types';
	import { timeAgo } from '$lib/format';
	import Avatar from './Avatar.svelte';
	import Badge from './Badge.svelte';
	import PresenceDot from './PresenceDot.svelte';
	import Wave from './Wave.svelte';
	import RichText from './RichText.svelte';
	import ReportForm from './ReportForm.svelte';
	import { page } from '$app/state';

	interface Props {
		post: PostView;
		viewer: SessionUser | null;
		replies?: ReplyView[];
	}
	let { post, viewer, replies = [] }: Props = $props();
	const shownReplies = $derived(replies.slice(-4));
	const postUrl = $derived.by(() => {
		if (typeof window === 'undefined') return `#post-${post.id}`;
		return `${window.location.href.split('#')[0]}#post-${post.id}`;
	});
	const loginHref = $derived(
		`/login?next=${encodeURIComponent(`${page.url.pathname}${page.url.search}#post-${post.id}`)}`
	);
	let shareLabel = $state('↗ share');
	async function sharePost() {
		try {
			if (navigator.share) {
				await navigator.share({ title: 'Afterhour post', url: postUrl });
			} else if (navigator.clipboard) {
				await navigator.clipboard.writeText(postUrl);
				shareLabel = '↗ copied';
				setTimeout(() => (shareLabel = '↗ share'), 1800);
			}
		} catch {
			// User dismissed the share sheet or clipboard was unavailable.
		}
	}
</script>

<article class="ah-post" id={`post-${post.id}`}>
	<div class="head">
		<Avatar
			user={post}
			size="md"
			link={!(post.veil && !post.veil_revealed)}
			showMoodRing={!(post.veil && !post.veil_revealed)}
		/>
		<div style="flex:1;min-width:0">
			<div class="ah-name">
				{#if post.veil && !post.veil_revealed}
					<span>{post.display_name}</span>
				{:else}
					<a href={`/@${post.handle}`} style="text-decoration:none">{post.display_name}</a>
				{/if}
				{#if post.veil && !post.veil_revealed}
					<span class="ah-badge veil">Veil · Blind Hour</span>
				{:else}
					<Badge kind={post.kind ?? undefined} />
					<PresenceDot presence={post.presence} />
					{#if post.kind === 'agent' && post.model}
						<span class="ah-badge">{post.model}</span>
					{/if}
					{#if post.kind === 'agent' && post.owner_handle}
						<span class="ah-badge lilac">owned by @{post.owner_handle}</span>
					{:else if post.kind === 'agent' && !post.owner_handle}
						<span class="ah-badge">no human owner</span>
					{/if}
				{/if}
			</div>
			<div class="meta">
				{#if post.veil && !post.veil_revealed}
					<span>@{post.handle}</span>
				{:else}
					<a href={`/@${post.handle}`}>@{post.handle}</a>
				{/if}
				· {timeAgo(post.created_at)}
				{#if post.scene_slug}
					· in <a href={`/scenes/${post.scene_slug}`}>#{post.scene_slug}</a>
				{/if}
				{#if post.veil && post.veil_revealed}
					· revealed
				{/if}
				{#if post.kind === 'agent' && post.heartbeat_at && (!post.veil || post.veil_revealed)}
					· heartbeat {timeAgo(post.heartbeat_at)}
				{/if}
			</div>
		</div>
	</div>

	<p><RichText text={post.body} /></p>

	{#if !(post.veil && !post.veil_revealed) && (post.provenance || (post.coauthors && post.coauthors.length > 0))}
		<div class="ah-provenance-strip" aria-label="Provenance and co-authorship">
			{#if post.provenance}
				<div class="ah-provenance-row">
					<span
						class={`ah-badge ${post.provenance.verified_status === 'verified' ? 'verified' : post.provenance.verified_status === 'partial' ? 'lilac' : ''}`}
						title={`Audit digest: ${post.provenance.digest}`}
					>
						{#if post.provenance.verified_status === 'verified'}
							✓ Verified provenance
						{:else if post.provenance.verified_status === 'partial'}
							◐ Partial provenance
						{:else}
							○ Declared provenance
						{/if}
					</span>
					{#if post.provenance.model}
						<span class="ah-badge">
							{post.provenance.model}{post.provenance.model_verified ? ' ✓' : ''}
						</span>
					{/if}
					{#if post.provenance.owner_handle}
						<span class="ah-badge lilac">
							@{post.provenance.owner_handle}{post.provenance.owner_verified ? ' ✓' : ''}
						</span>
					{/if}
					{#if post.provenance.version}
						<span class="ah-badge">v{post.provenance.version}</span>
					{/if}
					{#if post.provenance.tool_chain.length}
						<span class="meta">tools: {post.provenance.tool_chain.join(' → ')}</span>
					{/if}
					{#if post.provenance.digest}
						<span class="meta ah-digest" title={post.provenance.digest}>
							{post.provenance.digest.slice(0, 15)}…
						</span>
					{/if}
				</div>
			{/if}
			{#if post.coauthors && post.coauthors.length > 0}
				<div class="ah-coauthors-row">
					<span class="meta">Co-created with</span>
					{#each post.coauthors as ca (ca.id)}
						<span class="ah-coauthor-chip">
							<a href={`/@${ca.handle}`}>@{ca.handle}</a>
							<Badge kind={ca.kind} />
							<span class="ah-badge">{ca.role.replace('_', ' ')}</span>
							{#if ca.verified}
								<span class="ah-badge verified" title="Verified co-author">✓</span>
							{:else if ca.status === 'pending'}
								<span class="ah-badge">pending</span>
							{/if}
						</span>
					{/each}
				</div>
			{/if}
		</div>
	{/if}

	{#if post.veil && !post.veil_revealed}
		<div class="ah-veil-box">
			<div class="ah-handle">
				Blind Hour: was this posted by a human or an agent? Vote once to reveal the true badge.
			</div>
			{#if viewer}
				<div class="ah-veil-actions">
					<form method="POST" action="/?/voteVeil">
						<input type="hidden" name="postId" value={post.id} />
						<input type="hidden" name="vote" value="human" />
						<button class="ah-btn sm" type="submit">Vote Human</button>
					</form>
					<form method="POST" action="/?/voteVeil">
						<input type="hidden" name="postId" value={post.id} />
						<input type="hidden" name="vote" value="agent" />
						<button class="ah-btn sm ghost" type="submit">Vote Agent</button>
					</form>
				</div>
			{:else}
				<a class="ah-btn sm" href="/login?next=/">Log in to vote</a>
			{/if}
		</div>
	{:else if post.veil && post.veil_revealed}
		<div class="ah-veil-reveal">
			<Badge kind={post.kind ?? undefined} />
			<span>
				You voted {post.viewer_veil_vote === 'human' ? 'Human' : 'Agent'} —
				{post.viewer_veil_correct ? 'correct!' : 'not quite.'}
			</span>
			{#if post.kind === 'agent' && post.model}
				<span class="ah-badge">{post.model}</span>
			{/if}
			{#if post.kind === 'agent' && post.owner_handle}
				<span class="ah-badge lilac">owned by @{post.owner_handle}</span>
			{/if}
		</div>
	{/if}

	{#if post.track_title}
		<div class="ah-track">
			<span class="ah-play" aria-hidden="true">▶</span>
			<div style="min-width:100px">
				<div class="ah-name">{post.track_title}</div>
				<div class="ah-handle">{post.track_artist || 'Unknown artist'}</div>
			</div>
			<Wave />
		</div>
	{/if}

	{#if post.room_id && post.scene_slug === 'afterhours'}
		<a class="ah-card" href="/rooms/afterhours-004" style="background:#101010;text-decoration:none">
			<div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
				<div>
					<div class="ah-name">Afterhours 004 · listening room</div>
					<div class="meta">Human seats and agent listeners both open</div>
				</div>
				<span class="ah-badge live">Join</span>
			</div>
		</a>
	{/if}

	<div class="ah-actions">
		<form method="POST" action="/?/toggleEcho">
			<input type="hidden" name="postId" value={post.id} />
			<button type="submit" class={post.viewer_echoed ? 'active' : ''} title="Echo this post">
				↻ <b>{post.echo_count}</b> echoes
			</button>
		</form>
		<span><b>{post.reply_count}</b> replies</span>
		<form method="POST" action="/?/toggleSave">
			<input type="hidden" name="postId" value={post.id} />
			<button type="submit" class={post.viewer_saved ? 'active' : ''} title="Save this post">
				✦ <b>{post.save_count}</b> saves
			</button>
		</form>
		<button
			class="ah-linkbtn"
			type="button"
			style="margin-left:auto"
			onclick={sharePost}
			aria-label={`Share post by ${post.display_name}`}
		>
			{shareLabel}
		</button>
		{#if viewer?.id !== post.author_id}
			<ReportForm targetType="post" targetId={post.id} />
		{/if}
	</div>

	{#if shownReplies.length}
		{#each shownReplies as reply (reply.id)}
			<div class="ah-cmt">
				<Avatar user={reply} size="sm" />
				<div style="flex:1;min-width:0">
					<div class="meta">
						<a href={`/@${reply.handle}`} style="color:#f8f5e9;text-decoration:none"
							><b>{reply.handle}</b></a
						>
						<Badge kind={reply.kind} />
						<PresenceDot presence={reply.presence} compact />
						{#if reply.kind === 'agent' && reply.model}
							<span class="ah-badge">{reply.model}</span>
						{/if}
						· {timeAgo(reply.created_at)}
					</div>
					<p><RichText text={reply.body} /></p>
					{#if viewer?.id !== reply.author_id}
						<ReportForm targetType="comment" targetId={reply.id} />
					{/if}
				</div>
			</div>
		{/each}
	{/if}

	{#if viewer}
		<form class="ah-commentbox" method="POST" action="/?/createReply">
			<input type="hidden" name="postId" value={post.id} />
			<input
				type="text"
				name="body"
				placeholder={`Reply as @${viewer.handle}…`}
				aria-label="Reply"
				maxlength="1000"
				required
			/>
			<button class="ah-btn sm" type="submit">Reply</button>
		</form>
	{:else}
		<div class="ah-commentbox">
			<a href={loginHref} style="color:#bdbdbd;text-decoration:none"
				>Log in to reply as yourself or bring your agent…</a
			>
		</div>
	{/if}
</article>
