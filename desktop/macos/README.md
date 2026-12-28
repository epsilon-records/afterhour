# Afterhour for macOS (native desktop shell)

A native macOS desktop app for [Afterhour](https://afterhour.party), written in Rust
with direct Cocoa/WebKit bindings (`objc2`, `objc2-foundation`, `objc2-app-kit`,
`objc2-web-kit`). It hosts `https://afterhour.party` in a `WKWebView` inside a
standard `NSWindow` with the native titlebar, traffic lights and menu bar.

**No Electron. No Tauri. No Rune. No wry/tao cross-platform shell.** The app links
only AppKit and WebKit, so the rendered UI is the same web app and uses the system
WebKit engine.

License: **AGPL-3.0-only**, consistent with Afterhour.

## Features

- Native `NSApplication` + `NSWindow` with standard macOS titlebar/traffic lights,
  default size 1280×820, minimum size 820×560 and frame autosave/restore.
- Native menu bar: **Afterhour**, **Edit**, **View**, **Window**, **Help** with
  reload, force reload, back/forward, zoom in/out/actual size, open in browser,
  copy/paste, full screen and standard app/window actions.
- `WKWebViewConfiguration` with the persistent default `WKWebsiteDataStore`
  (cookies/localStorage for Clerk sessions), autoplay allowed, AirPlay and
  element fullscreen enabled.
- Navigation policy: loads `afterhour.party` (and subdomains) plus Clerk /
  `epsilonkit.id` auth domains in-app; other `http(s)` and `mailto:`/`tel:`
  links open in the default browser; unknown schemes are blocked. Links that open
  a new window follow the same rules, and Afterhour pages load in the main window.
- Sign-in with an emailed code. Google, GitHub and Discord sign-in do not work in
  the app yet: it explains this and asks people to use the emailed code.
- File uploads via `NSOpenPanel`, downloads via `NSSavePanel` and
  `WKDownloadDelegate`.
- Custom User-Agent suffix: `AfterhourDesktop/<version> (Rust; macOS)` appended
  to WebKit's default desktop User-Agent.
- `afterhour://` URL scheme and direct `https://afterhour.party/...` deep links,
  e.g. `afterhour://@alice` or `afterhour://tracks/123`.
- Offline/error page with retry when a main-frame load fails.
- App bundle (`Afterhour.app`) assembled from the Cargo release binary with
  `Info.plist` and an `.icns` icon generated from `static/favicon-512x512.png`.

## Architecture

```
desktop/macos/
  Info.plist                 Bundle metadata, afterhour:// URL scheme
  Cargo.toml                 Rust crate (objc2/AppKit/WebKit deps, macOS-only)
  src/main.rs                Entry point and module wiring
  src/app.rs                 NSApplication/NSWindow, WKWebView, delegates, menus
  src/policy.rs              Pure URL/navigation policy + unit tests
  src/deep_link.rs           Pure afterhour:// deep-link parser + unit tests
  src/user_agent.rs          User-Agent suffix + unit tests
  scripts/build-app.sh       Assembles dist/Afterhour.app and the distribution zip from cargo release
```

The pure policy, deep-link and user-agent modules have no AppKit dependency, so
their unit tests also run on Linux with `cargo test`; the full app builds on
macOS.

## Build and run

Requirements: an Apple Silicon Mac with macOS 12+, Xcode command line tools, Rust stable (1.80+; CI and
validation use Rust 1.100).

```sh
cd desktop/macos
cargo fmt --check
cargo clippy -- -D warnings
cargo test
cargo build --release

# Assemble Afterhour.app and Afterhour-macos-<version>.zip
# (cargo build --release is run by the script)
./scripts/build-app.sh
open dist/Afterhour.app
```

The release script writes:

- `desktop/macos/dist/Afterhour.app` — unsigned app bundle
- `desktop/macos/dist/Afterhour-macos-<version>.zip` — zip of the bundle

## Version number

`version` in `Cargo.toml` is the only version number. The build script writes it into
`Info.plist` and the zip name, the User-Agent reads it at compile time, and the website reads
it from the name of the uploaded zip. Run `cargo build` after changing it, so `Cargo.lock` follows.

The app is built for Apple Silicon only. Intel support needs a universal build and a test on
an Intel Mac, and we have not done either.

## Distribution from afterhour.party

Downloads are served directly from **afterhour.party**, not from GitHub
Releases. The app reads the artifact from the persistent droplet disk directory
configured by `AFTERHOUR_DOWNLOAD_DIR` (default `/app/data/downloads`).

Upload the release zip to the droplet at:

```
/app/data/downloads/Afterhour-macos-<version>.zip
```

For example, from a machine holding the built artifact:

```sh
ssh <droplet> 'mkdir -p /app/data/downloads'
scp desktop/macos/dist/Afterhour-macos-<version>.zip <droplet>:/app/data/downloads/
```

The site then serves it at:

```
https://afterhour.party/download/macos/Afterhour-macos-<version>.zip
```

The page shows the newest `Afterhour-macos-X.Y.Z.zip` in that directory. It takes the version from
the file name and calculates the SHA-256 checksum from the file, so a new release needs no website
change. Copy the file under a temporary name first, then rename it, so nobody downloads half a file.

Until that file exists, `/download/macos` shows a clear **macOS build
unavailable** state and the download endpoint returns `404` instead of linking
to GitHub. No app binary is committed to the repository. If the app runs in a
container, mount `/app/data/downloads` on the same persistent disk as uploads
and keep `AFTERHOUR_DOWNLOAD_DIR=/app/data/downloads`.

For a quick unbundled run: `cargo run --release --manifest-path desktop/macos/Cargo.toml`.
Deep links (`open 'afterhour://@alice'`) require the bundled app so LaunchServices
can register `CFBundleURLSchemes`.

## Signing and notarization

The plan for doing this in CI is in [RELEASE-PLAN.md](RELEASE-PLAN.md).

Local builds and CI builds have no Developer ID signature and are not notarized.
`scripts/build-app.sh` adds only a local ad-hoc signature over the whole app, which names no
developer. To sign with a Developer ID, opt in:

```sh
AFTERHOUR_CODESIGN_IDENTITY="Developer ID Application: Your Name (TEAMID)" \
  ./scripts/build-app.sh
```

For public distribution, build/sign first, then zip after signing (or re-zip
`dist/Afterhour.app`), notarize and staple the bundle:

```sh
xcrun notarytool submit dist/Afterhour-macos-<version>.zip \
  --keychain-profile "afterhour-notary" --wait
xcrun stapler staple dist/Afterhour.app
spctl --assess --type execute --verbose dist/Afterhour.app
# Re-create dist/Afterhour-macos-<version>.zip after stapling before upload.
```

Never commit certificates, API keys or notarization credentials.

## CI

`.github/workflows/macos.yml` runs on a macOS runner for changes under
`desktop/macos/`: `cargo fmt --check`, `cargo clippy -- -D warnings`,
`cargo test`, `cargo build --release` and app-bundle assembly.

## Known limitations

- The app is a WebKit shell of the hosted web app; it does not bundle an offline
  copy of Afterhour (the offline page only offers retry/status).
- Native microphone/camera permission prompts and JavaScript prompt() panels
  are not customised beyond WebKit defaults.
- Downloads save to a user-selected location; there is no download manager UI.
- Signing/notarization and release publishing are left to the release process.
