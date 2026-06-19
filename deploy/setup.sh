#!/usr/bin/env bash
# TripReel — bootstrap a FRESH Ubuntu 22.04/24.04 AWS instance (DEDICATED, not Sellence).
# Usage: scp the repo (or restore from tripreel-code.bundle) into ~/tripreel, then run this.
set -euo pipefail
echo "== system deps =="
sudo apt-get update -y
sudo apt-get install -y ffmpeg unzip git imagemagick python3-pip build-essential curl
# Remotion headless-Chromium runtime libs
sudo apt-get install -y libnss3 libdbus-1-3 libatk1.0-0 libatk-bridge2.0-0 libgbm1 \
  libasound2t64 libxcomposite1 libxdamage1 libxrandr2 libxkbcommon0 libpango-1.0-0 \
  libcairo2 libatspi2.0-0 libcups2 2>/dev/null || true
echo "== Node 20 =="
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs
echo "== Python MIR libs (librosa = beat/downbeat analysis) =="
pip3 install --quiet --break-system-packages numpy scipy librosa 2>/dev/null || pip3 install --quiet numpy scipy librosa
echo "== project deps =="
cd "$HOME/tripreel" && npm install
echo ""
echo "DONE. node=$(node -v)  ffmpeg=$(ffmpeg -version | head -1 | awk '{print $3}')"
echo "Next: place a WhatsApp export, run: node scripts/unzip-export.mjs <export.zip>"
echo "Analyze music: python3 scripts/analyze_final.py <track.mp3> assets/private/beatmap.json"
echo "Render:        npx remotion render src/index.ts MemoryFilm out/film.mp4"
