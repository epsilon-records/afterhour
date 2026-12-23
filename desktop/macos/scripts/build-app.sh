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

cargo build --release --manifest-path "$ROOT/Cargo.toml"

rm -rf "$APP_DIR"
mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources"
cp "$BIN" "$APP_DIR/Contents/MacOS/afterhour-desktop"
chmod +x "$APP_DIR/Contents/MacOS/afterhour-desktop"
cp "$ROOT/Info.plist" "$APP_DIR/Contents/Info.plist"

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

# Optional Developer ID signing (off by default; never notarizes automatically).
if [[ -n "${AFTERHOUR_CODESIGN_IDENTITY:-}" ]]; then
  codesign --force --deep --options runtime --timestamp \
    --sign "$AFTERHOUR_CODESIGN_IDENTITY" "$APP_DIR"
  echo "Signed $APP_DIR with $AFTERHOUR_CODESIGN_IDENTITY"
fi

APP_PARENT="$(cd "$(dirname "$APP_DIR")" && pwd)"
APP_NAME="$(basename "$APP_DIR")"
VERSION="$(awk -F'"' '/^version = / { print $2; exit }' "$ROOT/Cargo.toml")"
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
echo "Run: open \"$APP_DIR\""
