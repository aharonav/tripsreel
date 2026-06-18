#!/usr/bin/env python3
"""Proper music analysis (librosa) for the POC Story Engine.

Extracts, from any audio file:
  - tempo + a KICK-ALIGNED beat grid (so cuts land on the kick drum, not the snare)
  - kick onset times (low band) and snare onset times (mid band) separately
  - the snare-roll in the pre-drop build-up (accelerating snare hits -> exact cut times)
  - the drop (largest sustained low-end energy surge)
  - per-beat energy + a coarse "atmosphere" descriptor (tempo / energy / brightness)

Writes beatmap.json (same {durationSec, beats} contract + extra fields the builder uses).
Usage: python3 scripts/analyze_track.py <audio> <out.json>
"""
import sys, json, numpy as np, librosa
from scipy.signal import butter, sosfilt

def bp(y, sr, lo, hi):
    sos = butter(4, [lo, hi], btype="band", fs=sr, output="sos"); return sosfilt(sos, y)
def lp(y, sr, hi):
    sos = butter(4, hi, btype="low", fs=sr, output="sos"); return sosfilt(sos, y)

def main():
    src, out = sys.argv[1], sys.argv[2]
    sr = 22050
    y, _ = librosa.load(src, sr=sr, mono=True)
    dur = len(y) / sr
    y_h, y_p = librosa.effects.hpss(y)                 # percussive component = drums

    tempo = float(np.atleast_1d(librosa.beat.beat_track(y=y_p, sr=sr)[0])[0])
    period = 60.0 / tempo

    # per-instrument onsets
    kick = lp(y_p, sr, 120.0)
    snare = bp(y_p, sr, 180.0, 600.0)
    kick_on = librosa.onset.onset_detect(y=kick, sr=sr, units="time", backtrack=True)
    snare_on = librosa.onset.onset_detect(y=snare, sr=sr, units="time")

    # KICK-ALIGNED grid: phase the regular tempo grid onto the kick onsets
    start = float(kick_on[0]) if len(kick_on) else 0.0
    t = start
    while t - period > 0: t -= period
    grid = []
    while t <= dur + 1e-3:
        grid.append(round(float(t), 3)); t += period
    # how many grid points actually sit on a kick (sanity)
    on_kick = sum(1 for g in grid if len(kick_on) and np.min(np.abs(kick_on - g)) < 0.07)

    # per-beat energy (low-band RMS = how much "bass/kick" is present)
    energy, bass = [], []
    for b in grid:
        a, z = int(b*sr), int((b+period)*sr)
        seg = y[a:min(z, len(y))]; lseg = kick[a:min(z, len(kick))]
        energy.append(float(np.sqrt(np.mean(seg**2))) if len(seg) else 0.0)
        bass.append(float(np.sqrt(np.mean(lseg**2))) if len(lseg) else 0.0)
    energy = np.array(energy); en = (energy-energy.min())/(np.ptp(energy)+1e-9)
    bass = np.array(bass); bn = (bass-bass.min())/(np.ptp(bass)+1e-9)
    sm = np.convolve(en, np.ones(7)/7, mode="same")

    # drop = largest sustained low-end rise after the first 15%
    w = 8; s0 = max(w, int(0.15*len(sm))); best=(-1, None)
    for i in range(s0, len(sm)-w):
        rise = sm[i:i+w].mean() - sm[max(0,i-w):i].mean()
        if rise > best[0]: best = (rise, i)
    drop_sec = round(grid[best[1]], 3) if best[1] else None

    # build-up snare roll: snare onsets in the ~6s before the drop (they accelerate)
    roll = [round(float(s),3) for s in snare_on if drop_sec and drop_sec-6.5 <= s < drop_sec-0.05]

    # atmosphere descriptor
    cent = float(np.mean(librosa.feature.spectral_centroid(y=y, sr=sr)))
    atmosphere = {
        "tempo_bpm": round(tempo,1),
        "energy": round(float(en.mean()),2),
        "brightness_hz": round(cent),
        "feel": ("driving/energetic" if tempo>=120 and en.mean()>0.4 else
                 "mellow/warm" if tempo<100 else "moderate"),
    }

    json.dump({"durationSec": round(dur,3), "bpm": round(tempo,1), "dropSec": drop_sec,
               "beats": grid, "kickTimes": [round(float(k),3) for k in kick_on],
               "snareTimes": [round(float(s),3) for s in snare_on],
               "buildupSnareRoll": roll,
               "energy": [round(float(v),3) for v in sm],
               "bassEnergy": [round(float(v),3) for v in bn],
               "atmosphere": atmosphere}, open(out,"w"), indent=2)
    print(f"tempo={tempo:.1f}bpm period={period:.3f}s beats={len(grid)} on_kick={on_kick}/{len(grid)} "
          f"kicks={len(kick_on)} snares={len(snare_on)} drop@{drop_sec}s rollHits={len(roll)}")
    print("atmosphere:", atmosphere)

if __name__ == "__main__":
    main()
