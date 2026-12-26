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
			{#if data.download}
				<a class="ah-btn" href={data.download.url} download={data.download.filename} rel="noopener">
					Download for macOS
				</a>
				<span class="ah-empty">
					Version {data.download.version} · Apple Silicon · unsigned · zip
				</span>
			{:else}
				<span class="ah-badge">macOS build unavailable</span>
				<span class="ah-empty">
					The macOS download is not available on afterhour.party yet. Check back soon, or build from
					source below.
				</span>
			{/if}
			<a class="ah-btn ghost" href={data.sourceUrl} rel="noopener">Desktop README</a>
		</div>
		<h2>Before you download</h2>
		<ul>
			<li>
				<strong>You need a Mac with Apple Silicon</strong> (M1 or newer) and macOS 12 or newer. The app
				does not run on Intel Macs. Use Afterhour in your browser there.
			</li>
			<li>
				<strong>The app is unsigned.</strong> It has no Apple Developer ID signature, so macOS cannot
				confirm who made it.
			</li>
			<li>
				<strong>The app is not notarised yet.</strong> Apple has not checked it for malware, so macOS
				blocks it the first time you open it.
			</li>
			<li>
				In version 0.1.0, sign in with the code we email you. Signing in with Google, GitHub or
				Discord does not work in that version, because it continues in your browser instead of the
				app.
			</li>
		</ul>
		{#if data.download}
			<h2>Check the download</h2>
			<p>The SHA-256 checksum of {data.download.filename} is:</p>
			<p><code style="overflow-wrap:anywhere">{data.download.sha256}</code></p>
			<p>To compare it, run this in Terminal. If the result is different, do not open the app.</p>
			<!-- svelte-ignore a11y_no_noninteractive_tabindex (scrollable keyboard region) -->
			<pre
				class="ah-code"
				tabindex="0"
				role="region"
				aria-label="Checksum command">shasum -a 256 ~/Downloads/{data.download.filename}</pre>
			<p>
				Safari normally unpacks the zip and removes it, which leaves nothing to check. In that case,
				open Safari Settings, then General, turn off
				<strong>Open “safe” files after downloading</strong>, and download the zip again. Use the
				app from the zip you checked.
			</p>
			<h2>Open it the first time</h2>
			<ol>
				<li>
					Double-click the zip if it is not unpacked yet, then move Afterhour to your Applications
					folder.
				</li>
				<li>
					Open Afterhour. macOS blocks it. Close the message, and do not move the app to the Trash.
				</li>
				<li>
					Open System Settings, then Privacy &amp; Security. Scroll down to the message about
					Afterhour, choose <strong>Open Anyway</strong> and confirm. On macOS 12, use Security &amp;
					Privacy in System Preferences.
				</li>
				<li>
					If macOS says the app is damaged, or there is no Open Anyway button, check the checksum
					above first. If it matches, run this in Terminal and open the app again. It removes the
					download mark from Afterhour only, so macOS skips its first-open check for this app:
				</li>
			</ol>
			<!-- svelte-ignore a11y_no_noninteractive_tabindex (scrollable keyboard region) -->
			<pre
				class="ah-code"
				tabindex="0"
				role="region"
				aria-label="Command to remove the download mark">xattr -dr com.apple.quarantine /Applications/Afterhour.app</pre>
			<p>
				If you do not want to do this, <a href="/">use Afterhour in your browser</a>. It has the
				same features.
			</p>
		{/if}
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
				External links open in your default browser; Afterhour and its epsilonkit.id sign-in pages
				stay in the app.
			</li>
			<li>
				Native file upload and download panels, media playback and <code>afterhour://</code> deep links.
			</li>
			<li>A clear offline screen with retry when the network is unavailable.</li>
		</ul>
		<h2>Build from source</h2>
		<!-- svelte-ignore a11y_no_noninteractive_tabindex (scrollable keyboard region) -->
		<pre class="ah-code" tabindex="0" role="region" aria-label="Build commands">cd desktop/macos
cargo test
./scripts/build-app.sh
open dist/Afterhour.app</pre>
		<p class="ah-empty">
			Afterhour desktop is free software licensed under AGPL-3.0-only, consistent with Afterhour.
			See the
			<a href={data.sourceUrl}>desktop/macos source and README</a> for build notes.
		</p>
	</div>
</main>
