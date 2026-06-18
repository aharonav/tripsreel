#!/usr/bin/env python3
"""High-quality single-library music analysis with Essentia.

- RhythmExtractor2013 (multifeature): tracked BEAT TIMES (not a regular grid -> no drift)
- per-beat low-band loudness -> which beats are KICKS (so cuts land on the kick/downbeat)
- onsets -> snare-roll times in the pre-drop build-up
- per-beat energy -> pacing; low-end surge -> the drop
- danceability + loudness -> atmosphere

Writes beatmap.json (same {durationSec, beats} contract + kickBeats / snareTimes / etc.)
Usage: python3 scripts/essentia_analyze.py <audio> <out.json>
"""
import sys, json, numpy as np
import essentia.standard as es
from scipy.signal import butter, sosfilt

def main():
    src, out = sys.argv[1], sys.argv[2]
    sr = 44100
    audio = es.MonoLoader(filename=src, sampleRate=sr)()
    dur = len(audio) / sr

    bpm, beats, conf, _, _ = es.RhythmExtractor2013(method="multifeature")(audio)
    beats = [round(float(b), 3) for b in beats]
    period = float(np.median(np.diff(beats))) if len(beats) > 1 else 0.5

    low = sosfilt(butter(4, 130, btype="low", fs=sr, output="sos"), audio)
    def rms(sig, a, b):
        s = sig[max(0, a):b]; return float(np.sqrt(np.mean(s**2))) if len(s) else 0.0

    kick_e = np.array([rms(low, int(t*sr)-int(0.03*sr), int(t*sr)+int(0.06*sr)) for t in beats])
    thr = np.median(kick_e)
    kick_beats = [i for i, e in enumerate(kick_e) if e >= thr]   # beat indices that land on a kick

    full = np.array([rms(audio, int(t*sr), int(t*sr)+int(period*sr)) for t in beats])
    en = (full - full.min()) / (np.ptp(full) + 1e-9)
    sm = np.convolve(en, np.ones(7)/7, mode="same")

    # drop = largest sustained low-end rise after the first 15%
    w = 8; s0 = max(w, int(0.15*len(sm))); best = (-1, None)
    for i in range(s0, len(sm)-w):
        rise = sm[i:i+w].mean() - sm[max(0,i-w):i].mean()
        if rise > best[0]: best = (rise, i)
    drop_sec = round(beats[best[1]], 3) if best[1] else None

    onsets = list(es.OnsetRate()(audio)[0])
    roll = [round(float(o),3) for o in onsets if drop_sec and drop_sec-6.5 <= o < drop_sec-0.05]

    dance = float(es.Danceability()(audio)[0])
    loud = float(es.Loudness()(audio))
    atmosphere = {"tempo_bpm": round(float(bpm),1), "beat_confidence": round(float(conf),2),
                  "danceability": round(dance,2),
                  "feel": ("danceable/energetic" if dance>1.2 else "groovy" if dance>0.8 else "mellow")}

    json.dump({"durationSec": round(dur,3), "bpm": round(float(bpm),1), "dropSec": drop_sec,
               "beats": beats, "kickBeats": kick_beats,
               "snareTimes": [round(float(o),3) for o in onsets], "buildupSnareRoll": roll,
               "energy": [round(float(v),3) for v in sm], "atmosphere": atmosphere},
              open(out,"w"), indent=2)
    print(f"bpm={bpm:.1f} conf={conf:.2f} beats={len(beats)} kicks={len(kick_beats)}/{len(beats)} "
          f"onsets={len(onsets)} drop@{drop_sec}s roll={len(roll)}")
    print("atmosphere:", atmosphere)

if __name__ == "__main__":
    main()
