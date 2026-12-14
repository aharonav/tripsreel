#!/usr/bin/env python3
"""Music structure analyzer → MusicMap JSON (the input to the phrase-aware compiler).

    python3 scripts/analyze_structure.py <track.mp3> [out.json] [--bars-per-phrase 8]

Emits: { durationSec, beats[], downbeats[], phraseBoundaries[], sections[], dropSec,
buildStartSec } — see src/editplan/beatmap.ts (MusicMap). This is the librosa half of the
music<->story match: beats land cuts on the grid; downbeats/phrases let cuts land on
musical sentences (so the "ditty" stays intact); the drop + build drive the visual arc.

Pre-analyzed ONCE per catalog track (design §5). Pure analysis, no project deps."""
from __future__ import annotations
import json
import sys


def analyze(path: str, bars_per_phrase: int = 8) -> dict:
    import numpy as np
    import librosa

    y, sr = librosa.load(path, mono=True)
    duration = float(librosa.get_duration(y=y, sr=sr))

    # Beats + tempo (dynamic-programming beat tracker on the onset envelope).
    onset_env = librosa.onset.onset_strength(y=y, sr=sr)
    tempo, beat_frames = librosa.beat.beat_track(onset_envelope=onset_env, sr=sr, trim=False)
    beats = librosa.frames_to_time(beat_frames, sr=sr)

    # Build a tight, PHASE-LOCKED grid. librosa's raw beats jitter (0.60–0.79s on a steady
    # track) AND its phase/offset is often a hair off — which is what makes cuts feel late.
    # (1) octave-correct the tempo into a musical range; (2) anchor beat-1 to the strongest
    # onset near the first detected beat so the grid sits on a REAL hit; (3) lay a steady grid.
    if len(beats) > 4:
        bpm = float(np.atleast_1d(tempo)[0]) or (60.0 / float(np.median(np.diff(beats))))
        while bpm < 85:
            bpm *= 2
        while bpm > 170:
            bpm /= 2
        interval = 60.0 / bpm
        onset_times = librosa.times_like(onset_env, sr=sr)
        anchor = float(beats[0])
        nearby = np.abs(onset_times - anchor) <= interval * 0.5
        if nearby.any():
            anchor = float(onset_times[nearby][int(np.argmax(onset_env[nearby]))])
        first = anchor - interval * np.floor(anchor / interval)   # extend back toward 0
        beats = np.array([first + k * interval for k in range(int((duration - first) / interval) + 1)])
        tempo = bpm

    # Downbeats: assume 4/4, pick the bar phase that best aligns strong onsets. We estimate
    # the offset in [0,4) that maximizes onset strength on every-4th beat.
    obeat = onset_env[beat_frames] if len(beat_frames) else np.array([])
    best_off, best_score = 0, -1.0
    for off in range(4):
        score = float(obeat[off::4].sum()) if obeat.size else 0.0
        if score > best_score:
            best_off, best_score = off, score
    downbeats = beats[best_off::4]

    # Phrases: group every `bars_per_phrase` bars (the typical 8-bar "ditty"/section length).
    phrase_boundaries = downbeats[::bars_per_phrase]

    # Energy curve (RMS) → the riser/drop. A drop = a large sustained energy jump right
    # after a build; we find the frame with the biggest positive RMS delta over ~1s.
    rms = librosa.feature.rms(y=y)[0]
    rms_t = librosa.frames_to_time(np.arange(len(rms)), sr=sr)
    win = max(1, int(round(1.0 / (rms_t[1] - rms_t[0])))) if len(rms_t) > 1 else 1
    delta = rms[win:] - rms[:-win] if len(rms) > win else np.array([0.0])
    drop_idx = int(np.argmax(delta)) + win if delta.size else 0
    drop_sec = float(rms_t[min(drop_idx, len(rms_t) - 1)]) if len(rms_t) else 0.0
    # Build = where energy starts ramping toward the drop (~4s before, snapped to a downbeat).
    build_start = _nearest_at_or_before(downbeats, max(0.0, drop_sec - 4.0))

    # Sections: librosa Laplacian structural segmentation → boundary times; label by energy
    # relative to the track (low=verse/breakdown, high=chorus/drop), with the drop section
    # tagged explicitly.
    sections = _segment(y, sr, rms, rms_t, drop_sec)

    # Downsampled RMS energy curve (~2 Hz) — the reliable signal for highlight/chorus picking.
    hop = 0.5
    nbins = int(duration / hop) + 1
    energy_curve = []
    for k in range(nbins):
        seg = rms[(rms_t >= k * hop) & (rms_t < (k + 1) * hop)]
        energy_curve.append(round(float(seg.mean()) if len(seg) else 0.0, 5))

    return {
        "durationSec": round(duration, 3),
        "tempo": round(float(np.atleast_1d(tempo)[0]), 2),
        "beats": [round(float(b), 3) for b in beats],
        "downbeats": [round(float(b), 3) for b in downbeats],
        "phraseBoundaries": [round(float(b), 3) for b in phrase_boundaries],
        "sections": sections,
        "dropSec": round(drop_sec, 3),
        "buildStartSec": round(float(build_start), 3),
        "energyHopSec": hop,
        "energyCurve": energy_curve,
    }


def _nearest_at_or_before(grid, t: float) -> float:
    prev = 0.0
    for g in grid:
        if g > t:
            break
        prev = float(g)
    return prev


def _segment(y, sr, rms, rms_t, drop_sec: float) -> list[dict]:
    import numpy as np
    import librosa

    try:
        # Boundaries from a beat-synchronous chroma+MFCC recurrence (the librosa structure
        # recipe). Falls back to a single section if the track is too short.
        bounds = librosa.segment.agglomerative(
            librosa.feature.mfcc(y=y, sr=sr), 6
        )
        bt = librosa.frames_to_time(bounds, sr=sr)
        edges = [0.0, *[float(t) for t in bt], float(rms_t[-1]) if len(rms_t) else 0.0]
        edges = sorted(set(round(e, 3) for e in edges))
    except Exception:
        edges = [0.0, float(rms_t[-1]) if len(rms_t) else 0.0]

    hi = float(np.percentile(rms, 70)) if len(rms) else 0.0
    out = []
    for a, b in zip(edges, edges[1:]):
        if b <= a:
            continue
        seg_rms = rms[(rms_t >= a) & (rms_t < b)]
        e = float(seg_rms.mean()) if len(seg_rms) else 0.0
        if a <= drop_sec < b:
            label = "drop"
        elif e >= hi:
            label = "chorus"
        else:
            label = "verse"
        out.append({"startSec": a, "endSec": b, "label": label, "energy": round(e, 4)})
    return out


def main() -> None:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if not args:
        print("usage: analyze_structure.py <track> [out.json] [--bars-per-phrase N]", file=sys.stderr)
        sys.exit(2)
    track = args[0]
    out = args[1] if len(args) > 1 else None
    bpp = 8
    if "--bars-per-phrase" in sys.argv:
        bpp = int(sys.argv[sys.argv.index("--bars-per-phrase") + 1])
    result = analyze(track, bpp)
    text = json.dumps(result, indent=2)
    if out:
        with open(out, "w") as f:
            f.write(text)
        print(f"wrote {out}: {len(result['beats'])} beats, {len(result['phraseBoundaries'])} phrases, "
              f"drop@{result['dropSec']}s, {len(result['sections'])} sections", file=sys.stderr)
    else:
        print(text)


if __name__ == "__main__":
    main()
