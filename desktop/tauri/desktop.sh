#!/bin/sh
set -eu
cd "$(dirname "$0")"
action=$1
shift
if [ "${KEPT_EDITION:-}" = compat ]; then
  echo "Tauri only supports Kept Native. Use the standard Electron commands for compatibility builds." >&2
  exit 1
fi
if [ "$action" = package ] && [ "${KEPT_HIGH_REFRESH:-}" = 1 ]; then
  echo "High refresh is for local development only" >&2
  exit 1
fi
sh build.sh
suffix=
if [ "${KEPT_HIGH_REFRESH:-}" = 1 ]; then suffix=' 120'; fi
app="../.local-app/tauri/Kept${suffix}.app"
linux=../.local-app/kept-tauri-linux
case "$action" in
  run)
    if [ "$(uname)" = Darwin ]; then exec "$app/Contents/MacOS/kept-tauri" "$@"; fi
    exec "$linux/kept" "$@" ;;
  build) exit 0 ;;
  package)
    mkdir -p ../release/tauri
    arch=$(node -p process.arch)
    if [ "$(uname)" = Darwin ]; then
      ditto -c -k --keepParent "$app" "../release/tauri/Kept-tauri-mac-$arch-local.zip"
    else
      tar -C ../.local-app -czf "../release/tauri/Kept-tauri-linux-$arch.tar.gz" kept-tauri-linux
    fi ;;
  *) exit 1 ;;
esac
