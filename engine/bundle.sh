#!/bin/sh
# Build outside the desktop package. No Electron, Node or Navidrome required at runtime.
set -eu
cd "$(dirname "$0")/.."
target=${1:-$(rustc -vV | sed -n 's/^host: //p')}
profile=release
set --
case "$target" in
  arm-unknown-linux-gnueabihf)
    profile=pi
    set -- --no-default-features
    export VITE_KEPT_PI=1 VITE_KEPT_PI_ARCH=armv6
    ;;
  aarch64-unknown-linux-musl) echo "Use aarch64-unknown-linux-gnu for ALSA" >&2; exit 1 ;;
  *[!a-zA-Z0-9_-]*|'') echo 'Expected a Rust target triple' >&2; exit 1 ;;
esac
cargo build --locked --profile "$profile" "$@" --manifest-path engine/Cargo.toml --target "$target" --target-dir engine/target
name="kept-$target"
out="$PWD/engine/target/$name"
mkdir -p "$out"
pnpm --dir frontend build --outDir "$out/web" --emptyOutDir
if [ "$profile" = pi ]; then
  find "$out/web" -type f \( -name '*.js' -o -name '*.css' -o -name '*.html' \) -exec gzip -9k {} \;
fi
cp "engine/target/$target/$profile/kept-engine" engine/start.sh "$out/"
COPYFILE_DISABLE=1 tar --format=ustar -C engine/target -czf "$out.tar.gz" "$name"
echo "$out.tar.gz"
