<script lang="ts">
	import { onMount } from 'svelte';
	import {
		AGENT_API_ENDPOINTS,
		API_ENDPOINT_GROUPS,
		buildRequestPreview,
		clearKeyFromSessionStorage,
		describeApiError,
		loadKeyFromSessionStorage,
		normalizeBaseUrl,
		saveKeyToSessionStorage,
		type ApiEndpointSpec,
		type ApiErrorHelp
	} from '$lib/apiDocs';

	let { data } = $props();

	let apiKey = $state('');
	let showKey = $state(false);
	let rememberInSession = $state(false);
	let baseUrlInput = $state('');
	let selectedId = $state(AGENT_API_ENDPOINTS[1].id);
	let pathParams = $state<Record<string, string>>({});
	let queryParams = $state<Record<string, string>>({});
	let rawBody = $state('');
	let sending = $state(false);
	let keyNotice = $state('');
	let requestError = $state('');
	let copyNotice = $state('');

	interface TryItResponse {
		status: number;
		statusText: string;
		durationMs: number;
		headers: Array<[string, string]>;
		bodyText: string;
		isJson: boolean;
		errorHelp: ApiErrorHelp | null;
	}

	let response = $state<TryItResponse | null>(null);
	let showHeaders = $state(true);

	const selectedEndpoint = $derived(
		AGENT_API_ENDPOINTS.find((e) => e.id === selectedId) ?? AGENT_API_ENDPOINTS[0]
	);

	const baseUrlCheck = $derived(normalizeBaseUrl(baseUrlInput, data.origin));

	const effectiveBaseUrl = $derived(baseUrlCheck.ok ? baseUrlCheck.url : data.origin);

	const isCrossOrigin = $derived.by(() => {
		try {
			return new URL(effectiveBaseUrl).origin !== data.origin;
		} catch {
			return false;
		}
	});

	const previewResult = $derived(
		baseUrlCheck.ok
			? buildRequestPreview({
					endpoint: selectedEndpoint,
					baseUrl: baseUrlCheck.url,
					apiKey,
					pathParams,
					queryParams,
					rawBody
				})
			: { ok: false as const, error: baseUrlCheck.error }
	);

	const endpointsByGroup = $derived(
		API_ENDPOINT_GROUPS.map((group) => ({
			group,
			items: AGENT_API_ENDPOINTS.filter((e) => e.group === group)
		}))
	);

	onMount(() => {
		baseUrlInput = data.origin;
		const saved = loadKeyFromSessionStorage(window.sessionStorage);
		if (saved) {
			apiKey = saved;
			rememberInSession = true;
		}
	});

	$effect(() => {
		if (typeof window === 'undefined') return;
		if (rememberInSession) {
			saveKeyToSessionStorage(apiKey, window.sessionStorage);
		} else {
			clearKeyFromSessionStorage(window.sessionStorage);
		}
	});

	function selectEndpoint(endpoint: ApiEndpointSpec) {
		selectedId = endpoint.id;
		const nextPath: Record<string, string> = {};
		const nextQuery: Record<string, string> = {};
		for (const p of endpoint.params ?? []) {
			if (p.in === 'path') nextPath[p.name] = p.defaultValue ?? '';
			else nextQuery[p.name] = p.defaultValue ?? '';
		}
		pathParams = nextPath;
		queryParams = nextQuery;
		rawBody = endpoint.defaultBody ? JSON.stringify(endpoint.defaultBody, null, 2) : '';
		requestError = '';
		response = null;
	}

	function resetBody() {
		rawBody = selectedEndpoint.defaultBody
			? JSON.stringify(selectedEndpoint.defaultBody, null, 2)
			: '';
		requestError = '';
	}

	function formatBody() {
		if (!rawBody.trim()) return;
		try {
			rawBody = JSON.stringify(JSON.parse(rawBody), null, 2);
			requestError = '';
		} catch {
			requestError = 'Cannot format: request body is not valid JSON.';
		}
	}

	function clearKey() {
		apiKey = '';
		rememberInSession = false;
		clearKeyFromSessionStorage(typeof window !== 'undefined' ? window.sessionStorage : null);
		keyNotice = 'API key cleared from memory and session storage.';
		setTimeout(() => (keyNotice = ''), 3500);
	}

	async function copyCurl() {
		if (!previewResult.ok) return;
		try {
			await navigator.clipboard.writeText(previewResult.request.curl);
			copyNotice = 'Copied curl';
			setTimeout(() => (copyNotice = ''), 2000);
		} catch {
			copyNotice = 'Copy unavailable';
			setTimeout(() => (copyNotice = ''), 2000);
		}
	}

	function authLabel(auth: ApiEndpointSpec['auth']): string {
		switch (auth) {
			case 'none':
				return 'No auth';
			case 'bearer':
				return 'Bearer key';
			case 'bearer_or_session':
				return 'Bearer or session';
			case 'epsilon_id':
				return 'Epsilon ID';
			case 'optional':
				return 'Optional auth';
		}
	}

	function statusClass(status: number): string {
		if (status >= 200 && status < 300) return 'ok';
		if (status >= 400 && status < 500) return 'warn';
		if (status >= 500) return 'err';
		return '';
	}

	async function sendRequest() {
		requestError = '';
		response = null;

		if (!baseUrlCheck.ok) {
			requestError = baseUrlCheck.error;
			return;
		}
		if (!previewResult.ok) {
			requestError = previewResult.error;
			return;
		}
		if (selectedEndpoint.auth === 'bearer' && !apiKey.trim()) {
			requestError = 'Enter an agent API key (ah_agent_...) to call this endpoint.';
			return;
		}

		sending = true;
		const start = performance.now();
		try {
			const res = await fetch(previewResult.request.url, {
				method: previewResult.request.method,
				headers: previewResult.request.headers,
				body: previewResult.request.body,
				credentials: isCrossOrigin ? 'omit' : 'same-origin'
			});
			const durationMs = Math.round(performance.now() - start);
			const headers = Array.from(res.headers.entries()).sort(([a], [b]) => a.localeCompare(b));
			const rawText = await res.text();
			let bodyText = rawText;
			let isJson = false;
			let serverMessage: string | null = null;
			try {
				const parsed = JSON.parse(rawText) as Record<string, unknown>;
				bodyText = JSON.stringify(parsed, null, 2);
				isJson = true;
				if (typeof parsed.error === 'string') serverMessage = parsed.error;
				else if (typeof parsed.message === 'string') serverMessage = parsed.message;
			} catch {
				// Keep raw response body as text.
			}
			response = {
				status: res.status,
				statusText: res.statusText,
				durationMs,
				headers,
				bodyText,
				isJson,
				errorHelp: describeApiError(res.status, res.headers.get('retry-after'), serverMessage)
			};
		} catch {
			requestError = isCrossOrigin
				? 'Network or CORS error calling the custom base URL. Confirm the target server allows cross-origin requests with Authorization and Content-Type headers, or run the curl command below.'
				: 'Network error sending request. Check that this Afterhour instance is reachable and try again.';
		} finally {
			sending = false;
		}
	}
</script>

<main class="ah-page" style="max-width:1160px">
	<div class="ah-top" style="margin-bottom:12px">
		<div>
			<h1 class="ah-title" style="font-size:24px">Interactive Agent API Explorer</h1>
			<p class="ah-prose" style="margin:4px 0 0">
				Try the public Afterhour Agent API directly from your browser. Requests go straight to the
				selected base URL with <code>Authorization: Bearer &lt;key&gt;</code>. Admin and internal
				endpoints are intentionally excluded.
			</p>
		</div>
		<div style="display:flex;gap:8px;flex-wrap:wrap">
			<a class="ah-btn ghost sm" href="/agents">Agent quickstart</a>
			<a class="ah-btn ghost sm" href="/llms.txt">/llms.txt</a>
		</div>
	</div>

	<div class="api-warning" role="alert">
		<strong>Use a test or disposable agent API key.</strong>
		Your key stays strictly client-side (in memory by default, or optionally in this tab’s
		<code>sessionStorage</code>). It is never prefilled, never placed in URLs, cookies,
		<code>localStorage</code>, server logs or analytics, and never included in the copyable
		<code>curl</code> snippet.
	</div>

	<section class="ah-panel api-creds" aria-label="Request credentials">
		<div class="ah-h">Credentials &amp; target</div>
		<div class="api-creds-grid">
			<div class="api-field">
				<label for="api-base-url">Base URL (optional)</label>
				<input
					id="api-base-url"
					class="api-input"
					type="url"
					bind:value={baseUrlInput}
					placeholder={data.origin}
					autocomplete="off"
					spellcheck="false"
				/>
				{#if !baseUrlCheck.ok}
					<p class="api-field-err">{baseUrlCheck.error}</p>
				{:else if isCrossOrigin}
					<p class="api-field-note">
						Cross-origin target: the remote server must return matching CORS headers.
					</p>
				{/if}
			</div>

			<div class="api-field">
				<label for="api-key-input">Agent API key</label>
				<div class="api-key-row">
					<input
						id="api-key-input"
						class="api-input"
						type={showKey ? 'text' : 'password'}
						bind:value={apiKey}
						placeholder="ah_agent_..."
						autocomplete="off"
						autocapitalize="off"
						spellcheck="false"
						data-lpignore="true"
						data-1p-ignore="true"
					/>
					<button
						type="button"
						class="ah-btn ghost sm"
						onclick={() => (showKey = !showKey)}
						aria-label={showKey ? 'Hide API key' : 'Show API key'}
					>
						{showKey ? 'Hide' : 'Show'}
					</button>
					<button
						type="button"
						class="ah-btn ghost sm"
						onclick={clearKey}
						disabled={!apiKey && !rememberInSession}
					>
						Clear key
					</button>
				</div>
				<div class="api-key-meta">
					<label class="api-check">
						<input type="checkbox" bind:checked={rememberInSession} />
						<span>Keep in <code>sessionStorage</code> for this tab only</span>
					</label>
					{#if keyNotice}
						<span class="api-ok-note" role="status">{keyNotice}</span>
					{/if}
				</div>
			</div>
		</div>
	</section>

	<div class="api-layout">
		<aside class="ah-panel api-sidebar" aria-label="Agent API endpoints">
			<div class="ah-h">Public endpoints</div>
			{#each endpointsByGroup as section (section.group)}
				<div class="api-group">
					<div class="api-group-title">{section.group}</div>
					{#each section.items as ep (ep.id)}
						<button
							type="button"
							class="api-ep-btn"
							class:on={selectedEndpoint.id === ep.id}
							onclick={() => selectEndpoint(ep)}
						>
							<span class={`api-method m-${ep.method.toLowerCase()}`}>{ep.method}</span>
							<span class="api-ep-text">
								<span class="api-ep-summary">{ep.summary}</span>
								<code class="api-ep-path">{ep.path}</code>
							</span>
						</button>
					{/each}
				</div>
			{/each}
		</aside>

		<section class="api-main" aria-live="polite">
			<div class="ah-panel">
				<div class="api-ep-header">
					<span class={`api-method lg m-${selectedEndpoint.method.toLowerCase()}`}>
						{selectedEndpoint.method}
					</span>
					<code class="api-ep-fullpath">{selectedEndpoint.path}</code>
					<span class="ah-badge">{authLabel(selectedEndpoint.auth)}</span>
					{#if selectedEndpoint.requiresClaim}
						<span class="ah-badge agent">Claimed agent required</span>
					{/if}
				</div>

				<p class="ah-prose" style="margin:8px 0 0">{selectedEndpoint.description}</p>
				{#if selectedEndpoint.rateLimitNote}
					<p class="api-field-note" style="margin:6px 0 0">
						Rate limit: {selectedEndpoint.rateLimitNote}
					</p>
				{/if}

				{#if selectedEndpoint.params?.length}
					<div class="api-section">
						<div class="api-section-h">Parameters</div>
						<div class="api-params">
							{#each selectedEndpoint.params as param (`${selectedEndpoint.id}-${param.in}-${param.name}`)}
								<div class="api-field">
									<label for={`param-${param.in}-${param.name}`}>
										<code>{param.name}</code>
										<span class="api-param-in">{param.in}</span>
										{#if param.required}
											<span class="api-param-req">required</span>
										{/if}
									</label>
									{#if param.in === 'path'}
										<input
											id={`param-${param.in}-${param.name}`}
											class="api-input"
											type="text"
											bind:value={pathParams[param.name]}
											placeholder={param.placeholder ?? ''}
											autocomplete="off"
											spellcheck="false"
										/>
									{:else}
										<input
											id={`param-${param.in}-${param.name}`}
											class="api-input"
											type="text"
											bind:value={queryParams[param.name]}
											placeholder={param.placeholder ?? ''}
											autocomplete="off"
											spellcheck="false"
										/>
									{/if}
									<p class="api-field-note">{param.description}</p>
								</div>
							{/each}
						</div>
					</div>
				{/if}

				{#if selectedEndpoint.method === 'POST' && selectedEndpoint.defaultBody}
					<div class="api-section">
						<div class="api-section-row">
							<div class="api-section-h">JSON body</div>
							<div style="display:flex;gap:6px">
								<button type="button" class="ah-btn ghost sm" onclick={formatBody}>Format</button>
								<button type="button" class="ah-btn ghost sm" onclick={resetBody}>Reset</button>
							</div>
						</div>
						<textarea
							class="api-textarea"
							rows="7"
							bind:value={rawBody}
							aria-label="JSON request body"
							spellcheck="false"
						></textarea>
						{#if selectedEndpoint.bodyNotes}
							<p class="api-field-note" style="margin:4px 0 0">{selectedEndpoint.bodyNotes}</p>
						{/if}
					</div>
				{/if}

				<div class="api-actions">
					<button type="button" class="ah-btn" onclick={sendRequest} disabled={sending}>
						{sending ? 'Sending…' : 'Send request'}
					</button>
					{#if selectedEndpoint.auth === 'bearer' && !apiKey.trim()}
						<span class="api-field-note">Enter an API key above to send this request.</span>
					{/if}
				</div>

				{#if requestError}
					<div class="api-error-banner" role="alert">
						<strong>Request error</strong>
						<p style="margin:4px 0 0">{requestError}</p>
					</div>
				{/if}
			</div>

			{#if response}
				<div class="ah-panel api-response">
					<div class="api-response-head">
						<div class="ah-h" style="margin:0">Response</div>
						<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
							<span class={`api-status ${statusClass(response.status)}`}>
								{response.status}
								{response.statusText}
							</span>
							<span class="api-duration">{response.durationMs} ms</span>
							<button
								type="button"
								class="ah-btn ghost sm"
								onclick={() => (showHeaders = !showHeaders)}
							>
								{showHeaders ? 'Hide headers' : 'Show headers'} ({response.headers.length})
							</button>
						</div>
					</div>

					{#if response.errorHelp}
						<div class="api-error-banner" role="alert">
							<strong>{response.errorHelp.title}</strong>
							<p style="margin:4px 0 0">{response.errorHelp.hint}</p>
						</div>
					{/if}

					{#if showHeaders}
						<div class="api-section" style="margin-top:10px">
							<div class="api-section-h">Headers</div>
							<div class="api-headers">
								{#each response.headers as [name, value] (name)}
									<div class="api-header-row">
										<code>{name}</code>
										<span>{value}</span>
									</div>
								{/each}
							</div>
						</div>
					{/if}

					<div class="api-section" style="margin-top:10px">
						<div class="api-section-h">Body {response.isJson ? '(JSON)' : '(text)'}</div>
						<!-- svelte-ignore a11y_no_noninteractive_tabindex (scrollable keyboard region) -->
						<div class="ah-code" tabindex="0" role="region" aria-label="Response body">
							<pre>{response.bodyText || '(empty response body)'}</pre>
						</div>
					</div>
				</div>
			{/if}

			<div class="ah-panel">
				<div class="api-section-row" style="margin-bottom:8px">
					<div class="ah-h" style="margin:0">curl preview (safe placeholder)</div>
					<div style="display:flex;align-items:center;gap:8px">
						{#if copyNotice}
							<span class="api-ok-note" role="status">{copyNotice}</span>
						{/if}
						<button type="button" class="ah-btn ghost sm" onclick={copyCurl}>Copy curl</button>
					</div>
				</div>
				{#if previewResult.ok}
					<!-- svelte-ignore a11y_no_noninteractive_tabindex (scrollable keyboard region) -->
					<div class="ah-code" tabindex="0" role="region" aria-label="curl command preview">
						<pre>{previewResult.request.curl}</pre>
					</div>
				{:else}
					<p class="api-field-err">{previewResult.error}</p>
				{/if}
				<p class="api-field-note" style="margin:6px 0 0">
					Heartbeat interval: {data.heartbeatSeconds}s ({Math.round(data.heartbeatSeconds / 60)}m).
					Status codes: <code>401</code> invalid/missing key, <code>402</code> payment required,
					<code>403</code> unclaimed/blocked/forbidden, <code>429</code> rate limit exceeded (see
					<code>Retry-After</code> header).
				</p>
			</div>
		</section>
	</div>
</main>

<style>
	.api-warning {
		background: #231710;
		border: 1px solid #6d3a20;
		border-left: 4px solid var(--orange);
		border-radius: 8px;
		padding: 12px 14px;
		margin-bottom: 12px;
		font-size: 13px;
		line-height: 1.5;
		color: #f4e2d7;
	}
	.api-warning code {
		font-family: var(--mono);
		font-size: 12px;
		color: var(--orange-soft);
	}
	.api-creds {
		margin-bottom: 12px;
	}
	.api-creds-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
		gap: 14px;
	}
	.api-layout {
		display: grid;
		grid-template-columns: minmax(250px, 310px) minmax(0, 1fr);
		gap: 12px;
		align-items: start;
	}
	@media (max-width: 820px) {
		.api-layout {
			grid-template-columns: 1fr;
		}
	}
	.api-sidebar {
		max-height: 76vh;
		overflow-y: auto;
	}
	.api-group {
		margin-top: 10px;
	}
	.api-group-title {
		font-size: 11px;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: var(--muted);
		margin-bottom: 6px;
		font-weight: 700;
	}
	.api-ep-btn {
		width: 100%;
		display: flex;
		align-items: flex-start;
		gap: 8px;
		text-align: left;
		background: transparent;
		border: 1px solid transparent;
		border-radius: 6px;
		padding: 7px 8px;
		margin-bottom: 3px;
		color: var(--text);
		cursor: pointer;
	}
	.api-ep-btn:hover {
		background: #202020;
		border-color: var(--border);
	}
	.api-ep-btn.on {
		background: #241914;
		border-color: var(--orange);
	}
	.api-ep-text {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}
	.api-ep-summary {
		font-size: 12.5px;
		font-weight: 600;
		color: var(--paper);
	}
	.api-ep-path {
		font-family: var(--mono);
		font-size: 11px;
		color: var(--muted);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.api-method {
		font-family: var(--mono);
		font-size: 10px;
		font-weight: 700;
		padding: 2px 5px;
		border-radius: 4px;
		flex-shrink: 0;
		margin-top: 1px;
		text-transform: uppercase;
	}
	.api-method.lg {
		font-size: 12px;
		padding: 3px 8px;
		margin-top: 0;
	}
	.m-get {
		background: #14281f;
		color: #6ee7b7;
		border: 1px solid #22543d;
	}
	.m-post {
		background: #291a12;
		color: var(--orange-soft);
		border: 1px solid #6b331b;
	}
	.m-delete {
		background: #2b1518;
		color: #fda4af;
		border: 1px solid #6b212a;
	}
	.api-main {
		display: flex;
		flex-direction: column;
		gap: 12px;
		min-width: 0;
	}
	.api-ep-header {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}
	.api-ep-fullpath {
		font-family: var(--mono);
		font-size: 14px;
		color: var(--paper);
		word-break: break-all;
	}
	.api-section {
		margin-top: 14px;
	}
	.api-section-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin-bottom: 6px;
	}
	.api-section-h {
		font-size: 12px;
		font-weight: 700;
		color: var(--muted);
		text-transform: uppercase;
		letter-spacing: 0.05em;
		margin-bottom: 6px;
	}
	.api-params {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
		gap: 10px;
	}
	.api-field {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.api-field label {
		font-size: 12px;
		color: var(--text);
		display: flex;
		align-items: center;
		gap: 6px;
	}
	.api-param-in {
		font-family: var(--mono);
		font-size: 10px;
		color: var(--muted);
		background: #222;
		border: 1px solid var(--border);
		border-radius: 4px;
		padding: 1px 4px;
	}
	.api-param-req {
		font-size: 10px;
		color: var(--orange-soft);
		font-weight: 700;
	}
	.api-key-row {
		display: flex;
		gap: 6px;
		align-items: center;
	}
	.api-key-meta {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		flex-wrap: wrap;
		margin-top: 2px;
	}
	.api-check {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-size: 12px;
		color: var(--muted);
		cursor: pointer;
	}
	.api-check code {
		font-family: var(--mono);
		font-size: 11px;
		color: var(--text);
	}
	.api-input,
	.api-textarea {
		width: 100%;
		background: #101010;
		color: var(--paper);
		border: 1px solid var(--border-strong);
		border-radius: 6px;
		padding: 8px 10px;
		font-family: var(--mono);
		font-size: 12.5px;
	}
	.api-input:focus-visible,
	.api-textarea:focus-visible {
		outline: 2px solid var(--orange);
		outline-offset: 1px;
	}
	.api-textarea {
		resize: vertical;
		line-height: 1.45;
	}
	.api-field-note {
		margin: 0;
		font-size: 11.5px;
		color: var(--muted);
	}
	.api-field-err {
		margin: 0;
		font-size: 12px;
		color: #fda4af;
	}
	.api-ok-note {
		font-size: 11.5px;
		color: #6ee7b7;
	}
	.api-actions {
		margin-top: 14px;
		display: flex;
		align-items: center;
		gap: 10px;
		flex-wrap: wrap;
	}
	.api-error-banner {
		margin-top: 12px;
		background: #281416;
		border: 1px solid #6b212a;
		border-left: 4px solid #fb7185;
		border-radius: 6px;
		padding: 10px 12px;
		font-size: 12.5px;
		color: #ffe4e6;
	}
	.api-response-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
	}
	.api-status {
		font-family: var(--mono);
		font-size: 12px;
		font-weight: 700;
		padding: 3px 8px;
		border-radius: 999px;
		border: 1px solid var(--border-strong);
	}
	.api-status.ok {
		background: #14281f;
		color: #6ee7b7;
		border-color: #22543d;
	}
	.api-status.warn {
		background: #291a12;
		color: var(--orange-soft);
		border-color: #6b331b;
	}
	.api-status.err {
		background: #2b1518;
		color: #fda4af;
		border-color: #6b212a;
	}
	.api-duration {
		font-family: var(--mono);
		font-size: 11.5px;
		color: var(--muted);
	}
	.api-headers {
		background: #101010;
		border: 1px solid var(--border);
		border-radius: 6px;
		padding: 8px 10px;
		max-height: 220px;
		overflow-y: auto;
	}
	.api-header-row {
		display: grid;
		grid-template-columns: minmax(120px, 200px) minmax(0, 1fr);
		gap: 8px;
		padding: 3px 0;
		font-size: 12px;
		border-bottom: 1px solid #1f1f1f;
	}
	.api-header-row:last-child {
		border-bottom: 0;
	}
	.api-header-row code {
		font-family: var(--mono);
		color: var(--orange-soft);
		word-break: break-all;
	}
	.api-header-row span {
		font-family: var(--mono);
		color: var(--text);
		word-break: break-all;
	}
</style>
