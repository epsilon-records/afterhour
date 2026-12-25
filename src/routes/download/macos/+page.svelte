<script lang="ts">
	let { data } = $props();
</script>

<main class="ah-page" style="max-width:820px">
	<div class="ah-panel ah-prose">
		<span class="ah-badge live">macOS native app</span>
		<h1 style="margin-top:10px">Afterhour for macOS</h1>
		<p>
			The Afterhour desktop app is a small native macOS shell written in Rust with direct AppKit and
			WebKit bindings. It opens <a href="https://afterhour.party">afterhour.party</a> in a standard macOS
			window with native traffic lights, menus and shortcuts. There is no Electron, no Tauri and no bundled
			browser engine beyond the system WKWebView, so the UI stays pixel-identical to the web app.
		</p>
		<div style="display:flex;gap:10px;flex-wrap:wrap;margin:22px 0;align-items:center">
			{#if data.available && data.downloadUrl}
				<a class="ah-btn" href={data.downloadUrl} download={data.filename} rel="noopener">
					Download for macOS
				</a>
				<span class="ah-empty">Version {data.version} · zip, served from afterhour.party</span>
			{:else}
				<span class="ah-badge">macOS build unavailable</span>
				<span class="ah-empty">
					The macOS download is not available on afterhour.party yet. Check back soon, or build from
					source below.
				</span>
			{/if}
			<a class="ah-btn ghost" href={data.sourceUrl} rel="noopener">Desktop README</a>
		</div>
		<p class="ah-empty">
			Requires macOS 12 or newer. Downloads are served directly from afterhour.party. See the
			<a href={data.sourceUrl}>desktop/macos source and README</a> for build, signing and notarization
			notes.
		</p>
		<h2>What you get</h2>
		<ul>
			<li>
				Native Afterhour, Edit, View, Window and Help menus with reload, back/forward, zoom and
				copy/paste shortcuts.
			</li>
			<li>
				Persistent website data store so Clerk sessions, cookies and localStorage survive restarts.
			</li>
			<li>
				External links open in your default browser; Afterhour and Clerk/epsilonkit.id auth domains
				stay in the app.
			</li>
			<li>
				Native file upload and download panels, media playback and <code>afterhour://</code> deep links.
			</li>
			<li>A clear offline screen with retry when the network is unavailable.</li>
		</ul>
		<h2>Build from source</h2>
		<pre class="ah-code">cd desktop/macos
cargo test
./scripts/build-app.sh
open dist/Afterhour.app</pre>
		<p class="ah-empty">
			Afterhour desktop is free software licensed under AGPL-3.0-only, consistent with Afterhour.
		</p>
	</div>
</main>
