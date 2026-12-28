#!/bin/sh
# Distribution builds prepare the model once. End users need no Python or network.
set -eu
cd "$(dirname "$0")/.."
cargo build --manifest-path ../engine/sound-model/Cargo.toml --release --locked
if [ -z "${KEPT_SOUND_PYTHON:-}" ]; then
  python3 -m venv bin/sound-build
  KEPT_SOUND_PYTHON="$PWD/bin/sound-build/bin/python"
  if [ "$(uname)" = Linux ]; then
    "$KEPT_SOUND_PYTHON" -m pip install --no-deps --index-url https://download.pytorch.org/whl/cpu torch==2.10.0
  fi
  "$KEPT_SOUND_PYTHON" -m pip install torch==2.10.0 transformers==4.53.1 numpy==2.2.6 onnx==1.24.0 onnxruntime==1.26.0
fi
exec "$KEPT_SOUND_PYTHON" ../spikes/sound/build-model.py
