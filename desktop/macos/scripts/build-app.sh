#!/usr/bin/env bash
# Build Afterhour.app from the cargo release binary.
# Usage: desktop/macos/scripts/build-app.sh [output app path]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_ROOT="$(cd "$ROOT/../.." && pwd)"
APP_DIR="${1:-$ROOT/dist/Afterhour.app}"
BIN="$ROOT/target/release/afterhour-desktop"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Afterhour.app can only be assembled on macOS." >&2
  exit 1
fi

# The website says the app is for Apple Silicon only, so never package anything else.
if [[ "$(uname -m)" != "arm64" ]]; then
  echo "Afterhour.app is built for Apple Silicon only. Build it on an Apple Silicon Mac." >&2
  exit 1
fi

# Cargo.toml holds the only version number. The build number must grow with each release.
VERSION="$(awk -F'"' '/^version = / { print $2; exit }' "$ROOT/Cargo.toml")"
if [[ ! "$VERSION" =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)$ ]]; then
  echo "Cargo.toml version must look like 1.2.3, found: $VERSION" >&2
  exit 1
fi
BUILD=$((10#${BASH_REMATCH[1]} * 10000 + 10#${BASH_REMATCH[2]} * 100 + 10#${BASH_REMATCH[3]}))

cargo build --release --manifest-path "$ROOT/Cargo.toml"

rm -rf "$APP_DIR"
mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources"
cp "$BIN" "$APP_DIR/Contents/MacOS/afterhour-desktop"
chmod +x "$APP_DIR/Contents/MacOS/afterhour-desktop"
sed -e "s/__VERSION__/$VERSION/" -e "s/__BUILD__/$BUILD/" "$ROOT/Info.plist" \
  >"$APP_DIR/Contents/Info.plist"

ICON_SRC="$REPO_ROOT/static/favicon-512x512.png"
if [[ -f "$ICON_SRC" ]]; then
  cp "$ICON_SRC" "$APP_DIR/Contents/Resources/AppIcon.png"
  if command -v sips >/dev/null 2>&1 && command -v iconutil >/dev/null 2>&1; then
    TMP="$(mktemp -d)"
    trap 'rm -rf "$TMP"' EXIT
    ICONSET="$TMP/AppIcon.iconset"
    mkdir -p "$ICONSET"
    sips -z 16 16 "$ICON_SRC" --out "$ICONSET/icon_16x16.png" >/dev/null
    sips -z 32 32 "$ICON_SRC" --out "$ICONSET/icon_16x16@2x.png" >/dev/null
    sips -z 32 32 "$ICON_SRC" --out "$ICONSET/icon_32x32.png" >/dev/null
    sips -z 64 64 "$ICON_SRC" --out "$ICONSET/icon_32x32@2x.png" >/dev/null
    sips -z 128 128 "$ICON_SRC" --out "$ICONSET/icon_128x128.png" >/dev/null
    sips -z 256 256 "$ICON_SRC" --out "$ICONSET/icon_128x128@2x.png" >/dev/null
    sips -z 256 256 "$ICON_SRC" --out "$ICONSET/icon_256x256.png" >/dev/null
    sips -z 512 512 "$ICON_SRC" --out "$ICONSET/icon_256x256@2x.png" >/dev/null
    cp "$ICON_SRC" "$ICONSET/icon_512x512.png"
    cp "$ICON_SRC" "$ICONSET/icon_512x512@2x.png"
    iconutil -c icns "$ICONSET" -o "$APP_DIR/Contents/Resources/AppIcon.icns"
  fi
fi

# Developer ID signing is optional and off by default. This script never notarizes.
if [[ -n "${AFTERHOUR_CODESIGN_IDENTITY:-}" ]]; then
  codesign --force --deep --options runtime --timestamp \
    --sign "$AFTERHOUR_CODESIGN_IDENTITY" "$APP_DIR"
  echo "Signed $APP_DIR with $AFTERHOUR_CODESIGN_IDENTITY"
else
  # Local ad-hoc signature. It names no developer, so the app is still unsigned for users and not
  # notarised. It covers the whole bundle; the linker alone covers only the program.
  codesign --force --sign - "$APP_DIR"
fi
codesign --verify --deep --strict "$APP_DIR"

APP_PARENT="$(cd "$(dirname "$APP_DIR")" && pwd)"
APP_NAME="$(basename "$APP_DIR")"
ZIP_NAME="Afterhour-macos-${VERSION}.zip"
ZIP_PATH="$APP_PARENT/$ZIP_NAME"
rm -f "$ZIP_PATH"
if command -v ditto >/dev/null 2>&1; then
  (cd "$APP_PARENT" && ditto -c -k --sequesterRsrc --keepParent "$APP_NAME" "$ZIP_NAME")
else
  (cd "$APP_PARENT" && zip -qry "$ZIP_NAME" "$APP_NAME")
fi

echo "Built $APP_DIR"
echo "Zip: $ZIP_PATH"
command -v shasum >/dev/null 2>&1 && echo "SHA-256: $(shasum -a 256 "$ZIP_PATH" | cut -d" " -f1)"
echo "Run: open \"$APP_DIR\""
