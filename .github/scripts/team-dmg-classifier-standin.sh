#!/bin/bash
# Builds that never ship (not the team-dmg branch): with no trained model committed, package
# the public BGE-small stand-in so the classifier can be measured in the built app.
set -euo pipefail
[[ -f apps/server/precision-model/manifest.json ]] && exit 0

venv="$RUNNER_TEMP/classifier-export"
system=python3
python="$venv/bin/python"
torch_index=()
if [[ "$RUNNER_OS" == Windows ]]; then
  system=python
  python="$venv/Scripts/python.exe"
elif [[ "$RUNNER_OS" == Linux ]]; then
  # The default Linux wheel carries CUDA.
  torch_index=(--index-url https://download.pytorch.org/whl/cpu)
else
  # The newest macOS interpreter can be ahead of onnxruntime's wheels.
  for candidate in python3.13 python3.12; do
    if command -v "$candidate" >/dev/null; then
      system="$candidate"
      break
    fi
  done
fi
"$system" --version
"$system" -m venv "$venv"
"$python" -m pip install -q torch ${torch_index[@]+"${torch_index[@]}"}
"$python" -m pip install -q transformers onnx onnxruntime huggingface_hub
"$python" -I apps/server/scripts/export-precision-model.py \
  --version precision-standin-bge-small-v0 --cutoff 0
