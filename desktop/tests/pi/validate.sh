#!/bin/sh
# Run via pnpm from desktop. Only synthetic assets and the selected app build enter Docker.
set -eu
cd "$(dirname "$0")/../.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
trap 'exit 1' INT TERM
mkdir "$work/image" "$work/test"
cp tests/pi/Dockerfile scripts/fetch-navidrome.mjs "$work/image/"
case "$(docker info --format '{{.Architecture}}')" in
  aarch64|arm64) ;;
  *) echo 'Use a native ARM64 Docker engine for timing measurements.' >&2; exit 1 ;;
esac
image=$(docker build --platform linux/arm64 -q "$work/image")
echo "Pi playback image $image"
cp tests/pi/*.mjs ../frontend/tests/agent/fixture.mjs "$work/test/"
cp service-lifecycle.js "$work/test/service-lifecycle.mjs"
pnpm --dir ../frontend build --outDir "$work/test/web"
chmod -R a+rX "$work/test"

run() {
  echo "Pi playback - $2, CPU quota $1"
  docker run --rm --init --platform linux/arm64 --network none \
    --cpuset-cpus=0-3 --cpus="$1" --memory=2g --memory-swap=2g \
    --mount "type=bind,src=$work/test,target=/lab/test,readonly" \
    "$image" "$2"
}

status=0
run 1 idle || status=1
run 4 import || status=1
run 1 import || status=1
exit "$status"
