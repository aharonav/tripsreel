"""Accurate beats + downbeats via madmom's DBN downbeat tracker (RNN activations → dynamic
Bayesian network). Far tighter than librosa's tracker for cut-on-beat editing.

Run with the madmom venv:  /tmp/mm/bin/python scripts/analyze_madmom.py <track> <out.json>
Output: { "beats": [t,...], "downbeats": [t,...], "bpm": float }
"""
import sys
import json
from madmom.features.downbeats import RNNDownBeatProcessor, DBNDownBeatTrackingProcessor

path, out = sys.argv[1], sys.argv[2]
act = RNNDownBeatProcessor()(path)
# Try 4/4 then 3/4; the DBN picks the bar length that best fits.
db = DBNDownBeatTrackingProcessor(beats_per_bar=[4, 3], fps=100)(act)
beats = [round(float(t), 3) for t, _ in db]
downbeats = [round(float(t), 3) for t, p in db if int(p) == 1]
bpm = round(60.0 / ((beats[-1] - beats[0]) / (len(beats) - 1)), 2) if len(beats) > 1 else 0.0
json.dump({"beats": beats, "downbeats": downbeats, "bpm": bpm}, open(out, "w"))
print(f"madmom: {len(beats)} beats, {len(downbeats)} downbeats, ~{bpm} BPM", file=sys.stderr)
