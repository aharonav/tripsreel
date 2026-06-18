#!/usr/bin/env python3
"""Detect tempo + beat grid from an audio file and write a beatmap.json the
POC loader understands ({durationSec, beats}). Real beat-sync, not a guessed BPM.

Method: decode to mono WAV (ffmpeg) -> spectral-flux onset envelope ->
autocorrelation tempo estimate (70-180 BPM) -> phase by comb-filter search ->
emit an even beat grid at the detected tempo+phase. Even spacing is intentional:
steady-tempo production music cuts cleaner on a precise grid than on jittery
per-onset picks.

Usage: python3 scripts/detect_beats.py <audio> <out.json> [max_seconds]
Requires: ffmpeg on PATH, numpy, scipy.
"""
import sys, json, subprocess, numpy as np
from scipy.io import wavfile

def main():
    src, out = sys.argv[1], sys.argv[2]
    cap = float(sys.argv[3]) if len(sys.argv) > 3 else None

    sr = 22050
    wav = "/tmp/_beatsrc.wav"
    subprocess.run(["ffmpeg", "-y", "-i", src, "-ac", "1", "-ar", str(sr), wav],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    fs, x = wavfile.read(wav)
    x = x.astype(np.float64)
    if x.ndim > 1:
        x = x.mean(axis=1)
    x /= (np.max(np.abs(x)) + 1e-9)

    # --- spectral-flux onset envelope ---
    hop, win = 512, 1024
    n = 1 + (len(x) - win) // hop
    w = np.hanning(win)
    env = np.zeros(n)
    prev = None
    for i in range(n):
        mag = np.abs(np.fft.rfft(x[i*hop:i*hop+win] * w))
        if prev is not None:
            d = mag - prev
            env[i] = d[d > 0].sum()
        prev = mag
    env -= env.mean()
    efps = fs / hop  # envelope samples per second

    # --- tempo via autocorrelation, restricted to a sane BPM octave ---
    ac = np.correlate(env, env, mode="full")[len(env)-1:]
    min_bpm, max_bpm = 70.0, 180.0
    lo, hi = int(efps*60/max_bpm), int(efps*60/min_bpm)
    period = lo + int(np.argmax(ac[lo:hi+1]))      # lag in envelope samples
    bpm = 60.0 * efps / period

    # --- phase: pick the offset whose beat comb collects the most onset energy ---
    scores = [env[np.arange(off, len(env), period)].sum() for off in range(period)]
    off = int(np.argmax(scores))

    # --- emit even grid ---
    total = len(x)/fs if cap is None else min(cap, len(x)/fs)
    idx = np.arange(off, len(env), period)
    beats = [round(float(i/efps), 3) for i in idx if i/efps <= total + 1e-3]
    json.dump({"durationSec": round(total, 3), "bpm": round(bpm, 1), "beats": beats},
              open(out, "w"), indent=2)
    print(f"bpm={bpm:.1f}  beat_period={period/efps:.3f}s  phase_offset={off/efps:.3f}s  "
          f"beats={len(beats)}  dur={total:.1f}s")

if __name__ == "__main__":
    main()
