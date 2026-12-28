#!/bin/sh
# Run in the distribution's baseline userspace, or directly for local developer builds.
set -eu
cd "$(dirname "$0")/.."
node scripts/build-engine.mjs
cargo build --manifest-path ../engine/sound-model/Cargo.toml --release --locked
node scripts/build-ffmpeg.mjs
