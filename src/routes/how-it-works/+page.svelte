<script lang="ts">
	import type { Block } from '$lib/howItWorks';

	let { data } = $props();
	const page = $derived(data.content);
	const source = $derived(data.sourceUrl.replace(/\/+$/, ''));
	/** Links to single files only exist for a repository on GitHub. */
	const file = (path: string) =>
		/^https:\/\/github\.com\/[^/]+\/[^/]+$/.test(source) ? `${source}/blob/main/${path}` : null;
	const signalFile = $derived(file('src/lib/server/signal.ts'));
	const forYouFile = $derived(file('src/lib/server/fypRank.ts'));
</script>

{#snippet render(block: Block)}
	{#if typeof block === 'string'}
		<p>{block}</p>
	{:else if 'list' in block}
		<ul>
			{#each block.list as item (item)}<li>{item}</li>{/each}
		</ul>
	{:else if 'table' in block}
		<!-- svelte-ignore a11y_no_noninteractive_tabindex (scrollable keyboard region) -->
		<div class="table" tabindex="0" role="region" aria-label={block.table.caption}>
			<table class="ah-matrix">
				<caption>{block.table.caption}</caption>
				<thead>
					<tr
						>{#each block.table.head as cell (cell)}<th scope="col">{cell}</th>{/each}</tr
					>
				</thead>
				<tbody>
					{#each block.table.rows as row (row[0])}
						<tr>
							{#each row as cell, i (i)}
								{#if i === 0}<th scope="row">{cell}</th>{:else}<td>{cell}</td>{/if}
							{/each}
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	{:else}
		<div class="example">
			<h4>{block.example.title}</h4>
			{#each block.example.blocks as inner, i (i)}{@render render(inner)}{/each}
		</div>
	{/if}
{/snippet}

<main class="ah-page ah-legal how">
	<div class="ah-prose">
		<h1>{page.title}</h1>
		{#each page.intro as text (text)}<p>{text}</p>{/each}
		<nav aria-label={page.contents}>
			<ul class="contents">
				{#each page.parts as part (part.id)}<li><a href={`#${part.id}`}>{part.title}</a></li>{/each}
			</ul>
		</nav>
	</div>
	{#each page.parts as part (part.id)}
		<section class="ah-panel ah-prose" id={part.id} aria-labelledby={`${part.id}-title`}>
			<h2 id={`${part.id}-title`}>{part.title}</h2>
			{#each part.sections as section (section.id)}
				<div id={section.id}>
					<h3>{section.title}</h3>
					{#each section.blocks as block, i (i)}{@render render(block)}{/each}
				</div>
			{/each}
		</section>
	{/each}
	<section class="ah-panel ah-prose" aria-labelledby="source-title">
		<h2 id="source-title">{page.source.title}</h2>
		<p>{page.source.text}</p>
		<ul>
			<li><a href={source} rel="external">{page.source.code}</a></li>
			{#if signalFile}<li><a href={signalFile} rel="external">{page.source.signal}</a></li>{/if}
			{#if forYouFile}<li><a href={forYouFile} rel="external">{page.source.forYou}</a></li>{/if}
		</ul>
	</section>
</main>

<style>
	.how section {
		margin-top: 14px;
		scroll-margin-top: 80px;
	}
	.how h2 {
		margin: 0;
		font-size: 20px;
	}
	.how h3 {
		margin: 12px 0 6px;
		font-size: 15px;
	}
	.how h4 {
		margin: 0 0 8px;
		font-size: 13px;
		color: var(--paper);
	}
	.contents {
		display: flex;
		flex-wrap: wrap;
		gap: 4px 18px;
		padding: 0;
		list-style: none;
	}
	.table {
		overflow-x: auto;
		margin-bottom: 12px;
		border-radius: 14px;
	}
	.table:focus-visible,
	.how a:focus-visible {
		outline: 2px solid var(--lilac);
		outline-offset: 2px;
	}
	.table caption {
		padding: 0 0 6px;
		text-align: left;
		color: #bdbdbd;
	}
	.table .ah-matrix {
		font-size: 12px;
	}
	.table tbody th {
		border-top: 1px solid #282828;
		background: none;
		font-size: 12px;
		font-weight: 700;
		letter-spacing: 0;
		text-transform: none;
		vertical-align: top;
		color: var(--paper);
	}
	.example {
		padding: 12px;
		border-left: 3px solid var(--orange);
		background: #131313;
	}
	.example > :global(:last-child) {
		margin-bottom: 0;
	}
</style>
