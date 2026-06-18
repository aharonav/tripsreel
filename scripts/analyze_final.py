#!/usr/bin/env python3
"""One-library music analysis (librosa) for the POC Story Engine.

- adaptive TRACKED beats (123.0, zero drift — locked to onset peaks)
- DOWNBEAT phase (which beat is beat 1 of the 4/4 bar) -> cut "on the 4th"
- snare onsets (percussive mid band) -> the accelerating pre-drop build-up roll
- low-end surge -> the drop (snapped to a downbeat)
- per-beat energy + atmosphere (tempo / brightness / rms)

Writes beatmap.json: {durationSec, bpm, beats, downbeatPhase, downbeats,
snareTimes, buildupSnareRoll, dropSec, energy, atmosphere}
Usage: python3 scripts/analyze_final.py <audio> <out.json>
"""
import sys, json, numpy as np, librosa
from scipy.signal import butter, sosfilt

def main():
    src, out = sys.argv[1], sys.argv[2]
    sr = 44100
    y, _ = librosa.load(src, sr=sr, mono=True)
    dur = len(y) / sr
    yh, yp = librosa.effects.hpss(y)

    tempo, bf = librosa.beat.beat_track(y=y, sr=sr, hop_length=512, trim=False)
    beats = [round(float(t), 3) for t in librosa.frames_to_time(bf, sr=sr, hop_length=512)]
    period = float(np.median(np.diff(beats)))

    low = sosfilt(butter(4, 120, btype="low", fs=sr, output="sos"), y)
    snareband = sosfilt(butter(4, [180, 600], btype="band", fs=sr, output="sos"), yp)
    def rms(sig, t, w0=0.0, w1=None):
        a = int((t+w0)*sr); b = int((t+(w1 if w1 is not None else period))*sr)
        s = sig[max(0,a):b]; return float(np.sqrt(np.mean(s**2))) if len(s) else 0.0

    lowe = np.array([rms(low, t, -0.03, 0.06) for t in beats])
    # downbeat phase = the beat-position mod 4 with the most low-end (the bar's strong beat)
    phase = int(max(range(4), key=lambda p: lowe[p::4].sum()))
    downbeats = [beats[i] for i in range(len(beats)) if i % 4 == phase]

    full = np.array([rms(y, t) for t in beats])
    en = (full-full.min())/(np.ptp(full)+1e-9)
    sm = np.convolve(en, np.ones(7)/7, mode="same")
    w=8; s0=max(w,int(0.15*len(sm))); best=(-1,None)
    for i in range(s0, len(sm)-w):
        r = sm[i:i+w].mean()-sm[max(0,i-w):i].mean()
        if r>best[0]: best=(r,i)
    drop_raw = beats[best[1]] if best[1] else None
    drop_sec = round(min(downbeats, key=lambda d: abs(d-drop_raw)), 3) if drop_raw and downbeats else drop_raw

    son = librosa.onset.onset_detect(y=snareband, sr=sr, units="time", backtrack=True)
    roll = [round(float(s),3) for s in son if drop_sec and drop_sec-6.5 <= s < drop_sec-0.05]

    cent = float(np.mean(librosa.feature.spectral_centroid(y=y, sr=sr)))
    atmosphere = {"tempo_bpm": round(float(np.atleast_1d(tempo)[0]),1),
                  "brightness_hz": round(cent), "rms_energy": round(float(en.mean()),2),
                  "feel": "driving/energetic" if en.mean()>0.4 else "mellow"}

    json.dump({"durationSec": round(dur,3), "bpm": round(float(np.atleast_1d(tempo)[0]),1),
               "beats": beats, "downbeatPhase": phase,
               "downbeats": [round(float(d),3) for d in downbeats],
               "snareTimes": [round(float(s),3) for s in son], "buildupSnareRoll": roll,
               "dropSec": drop_sec, "energy": [round(float(v),3) for v in sm],
               "atmosphere": atmosphere}, open(out,"w"), indent=2)
    print(f"bpm={float(np.atleast_1d(tempo)[0]):.1f} beats={len(beats)} downbeatPhase={phase} "
          f"downbeats={len(downbeats)} drop@{drop_sec}s rollHits={len(roll)}")
    print("atmosphere:", atmosphere)

if __name__ == "__main__":
    main()
