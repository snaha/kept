#!/bin/sh
set -eu
cd "$(dirname "$0")"
pnpm --dir .. build:engine
pnpm --dir .. build:frontend
suffix=
set -- --release --locked
if [ "$(uname)" = Darwin ] && [ "${KEPT_HIGH_REFRESH:-}" = 1 ]; then
  suffix=" 120"
  set -- "$@" --features high-refresh
fi
cargo build "$@"
case "$(uname)" in
  Darwin)
    app="../.local-app/Kept Tauri${suffix}.app"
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
    install -m 755 kept-tauri-llvmpipe "$bin/"
    ;;
  *) echo "Expected macOS or Linux" >&2; exit 1 ;;
esac
# Replacing the inode avoids macOS retaining a prior executable's code signature.
cp target/release/kept-tauri "$bin/kept-tauri.new-$$"
mv -f "$bin/kept-tauri.new-$$" "$bin/kept-tauri"
cp ../bin/kept-engine "$resources/kept-engine.new-$$"
mv -f "$resources/kept-engine.new-$$" "$resources/kept-engine"
rm -rf "$resources/spotify"
rm -f "$resources/features.js" "$resources/package.json"
if [ -n "${KEPT_SPOTIFY_PROFILE:-}" ]; then
  cargo build --manifest-path provider/Cargo.toml --release --locked
  node stage-spotify.mjs "$KEPT_SPOTIFY_PROFILE" "$resources"
fi
if [ "$(uname)" = Darwin ]; then
  codesign --force --deep --sign - "$app"
  codesign --verify --deep --strict "$app"
fi
