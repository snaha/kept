#!/bin/sh
set -eu
cd "$(dirname "$0")"
pnpm --dir .. build:engine
pnpm --dir .. build:frontend
cargo build --release --locked
case "$(uname)" in
  Darwin)
    app='../.local-app/Kept Tauri.app'
    bin="$app/Contents/MacOS"
    resources="$app/Contents/Resources"
    mkdir -p "$bin" "$resources"
    cp ../build/icon-mac.icns "$resources/"
    cp Info.plist "$app/Contents/"
    ;;
  Linux)
    bin='../.local-app/kept-tauri-linux'
    resources="$bin"
    mkdir -p "$bin"
    ;;
  *) echo "Expected macOS or Linux" >&2; exit 1 ;;
esac
cp target/release/kept-tauri "$bin/"
cp ../bin/kept-engine "$resources/"
rm -rf "$resources/spotify"
rm -f "$resources/features.js" "$resources/package.json"
if [ -n "${KEPT_SPOTIFY_PROFILE:-}" ]; then
  node stage-spotify.mjs "$KEPT_SPOTIFY_PROFILE" "$resources"
fi
if [ "$(uname)" = Darwin ]; then
  codesign --force --deep --sign - "$app"
  codesign --verify --deep --strict "$app"
fi
