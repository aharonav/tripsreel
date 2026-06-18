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

    # --- BASS/KICK onset envelope: spectral flux restricted to the low band
    #     (~30-200 Hz) so beats track the drum/bass, not hi-hats or vocals ---
    hop, win = 512, 1024
    binhz = fs / win                       # Hz per FFT bin (~21.5 Hz)
    lo_bin = max(1, int(30 / binhz))
    hi_bin = int(200 / binhz)              # ~bin 9
    n = 1 + (len(x) - win) // hop
    w = np.hanning(win)
    env = np.zeros(n)
    prev = None
    for i in range(n):
        band = np.abs(np.fft.rfft(x[i*hop:i*hop+win] * w))[lo_bin:hi_bin+1]
        if prev is not None:
            d = band - prev
            env[i] = d[d > 0].sum()        # half-wave rectified low-band flux
        prev = band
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

    # --- per-beat energy (RMS of the raw signal across each beat interval) ---
    energy = []
    for b in beats:
        a = int(b*fs); z = int((b + period/efps)*fs)
        seg = x[a:min(z, len(x))]
        energy.append(float(np.sqrt(np.mean(seg**2))) if len(seg) else 0.0)
    energy = np.array(energy)
    e_norm = (energy - energy.min()) / (np.ptp(energy) + 1e-9)
    # smooth
    k = 5
    sm = np.convolve(e_norm, np.ones(k)/k, mode="same")

    # --- drop detection: largest sustained energy rise (mean of next 8 beats minus
    #     mean of prev 8), searched after the first ~15% of the track ---
    win = 8
    start_i = max(win, int(0.10*len(sm)))
    best_i, best_rise = None, -1
    for i in range(start_i, len(sm)-win):
        rise = sm[i:i+win].mean() - sm[max(0,i-win):i].mean()
        if rise > best_rise:
            best_rise, best_i = rise, i
    drop_sec = round(beats[best_i], 3) if best_i is not None else None

    json.dump({"durationSec": round(total, 3), "bpm": round(bpm, 1),
               "dropSec": drop_sec,
               "energy": [round(float(v), 3) for v in e_norm],
               "beats": beats},
              open(out, "w"), indent=2)
    print(f"bpm={bpm:.1f}  beat_period={period/efps:.3f}s  phase_offset={off/efps:.3f}s  "
          f"beats={len(beats)}  dur={total:.1f}s  drop@{drop_sec}s (beat #{best_i})")
    # ASCII energy timeline (one bar per ~2s) for authoring
    bars = " .:-=+*#%@"
    line, last_t = [], -2
    for b, v in zip(beats, sm):
        if b - last_t >= 2.0:
            line.append(bars[min(len(bars)-1, int(v*(len(bars)-1)))]); last_t = b
    print("energy: |" + "".join(line) + "|  (each char ~2s; drop marked above)")

if __name__ == "__main__":
    main()
