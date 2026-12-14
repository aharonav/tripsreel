#!/usr/bin/env bash
# Build the persistent audio-analysis venv (madmom + librosa) used to beat-map user-uploaded
# tracks. Lives in the repo (.venv-audio), NOT /tmp, so it survives reboots. Idempotent + self-
# healing: exits fast if already importable, otherwise (re)builds from scratch.
#
# Pinned combo that actually works (learned the hard way):
#   • Python 3.9   — madmom 0.16.1 uses `from collections import MutableSequence` (removed in 3.10)
#   • numpy 1.23.5 — madmom uses np.float (removed in numpy 1.24)
#   • setuptools 70.3 — newer setuptools dropped pkg_resources, which madmom imports at runtime
#   • madmom built with --no-build-isolation so it compiles against the pinned numpy/cython
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VENV="$ROOT/.venv-audio"
PY="$VENV/bin/python"
UV="${UV:-$HOME/.local/bin/uv}"

if [ -x "$PY" ] && "$PY" -c "import madmom, librosa, insightface, onnxruntime, sklearn" >/dev/null 2>&1; then
  echo "[audio-venv] OK ($VENV)"; exit 0
fi

echo "[audio-venv] building at $VENV (Python 3.9 + madmom + librosa)…"
rm -rf "$VENV"
"$UV" venv --python 3.9 "$VENV"
"$UV" pip install --python "$PY" "setuptools==70.3.0" wheel "numpy==1.23.5" "cython<3" scipy
"$UV" pip install --python "$PY" --no-build-isolation "madmom==0.16.1"
"$UV" pip install --python "$PY" librosa soundfile
# InsightFace (face detection/recognition) shares this venv — see scripts/face_people_insf.py.
"$UV" pip install --python "$PY" insightface onnxruntime opencv-python-headless scikit-learn
"$PY" -c "import madmom, librosa, insightface, onnxruntime, sklearn; print('[audio-venv] built OK')"
