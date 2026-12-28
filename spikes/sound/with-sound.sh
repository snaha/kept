#!/bin/sh
# Use only the executables from the locally built pack. Imported indexes are data.
set -eu
here=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
export LAB="$here"
export KEPT_SOUND_INDEX="$here/sound.sqlite"
export KEPT_SOUND_ENCODER="$here/runtime/kept-sound-model"
export KEPT_SOUND_MODELS="$here/portable"
export ORT_DYLIB_PATH="$here/runtime/ort"
export KEPT_FFMPEG="$here/runtime/ffmpeg"
exec "$@"
