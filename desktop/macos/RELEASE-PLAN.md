# Plan: sign, notarise and publish from CI

Nothing here is set up yet. The Apple Developer account for Epsilon Records LLC is not confirmed.

## Needed first

1. A confirmed Apple Developer Program membership (organisation).
2. A "Developer ID Application" certificate, exported with a password.
3. An App Store Connect API key that can notarise.
4. A GitHub environment named `macos-release` that needs a person's approval and accepts only
   `macos-v*` tags. It holds the certificate, its password, the API key and an upload key. No
   secret goes in the repository.

## Release job

Started by hand only (`workflow_dispatch`), so it never uses macOS minutes by itself.

1. Check that the tag matches `version` in `Cargo.toml`. Run format, lint and tests.
2. Import the certificate into a temporary keychain and delete the keychain at the end, even on failure.
3. Build with `AFTERHOUR_CODESIGN_IDENTITY` set. The script signs with the hardened runtime.
4. Submit the zip with `xcrun notarytool submit --wait`, then `xcrun stapler staple` the app.
5. Make the zip again, because the first one has no notarisation ticket.
6. Check with `codesign --verify --strict` and `spctl --assess --type execute`.
7. Keep the zip and its SHA-256 as a build artifact.

## Publish

1. A person downloads that artifact and does the hand-test on a Mac.
2. After approval, a second manual job copies the zip to `AFTERHOUR_DOWNLOAD_DIR` under a
   temporary name and renames it. Its upload key can write only to that directory.
3. The job reads the checksum from `/download/macos`, downloads the zip and compares both with
   the artifact.
4. To undo a release, remove its zip. The page then offers the previous version.

The website still says "unsigned" and "not notarised yet". Change that text in the same release.
