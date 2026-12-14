#!/usr/bin/env python3
"""Add a track to the music catalog (design §5, vibe-based selection).

  /tmp/mm/bin/python scripts/add_track.py <mp3|url> <id> <vibe> [title]
  vibe ∈ edm | chill | cinematic | feelgood

Runs the same analysis that built default.json — madmom (accurate beats/downbeats) merged over
librosa structure (sections / drop / build / energy) — writes assets/beatmaps/<id>.json + copies
the MP3 to assets/private/music/<id>.mp3, and upserts assets/tracks/catalog.json. The vibe maps
to an edit-grammar music profile so the chosen track also shapes the cut. Pre-run ONCE per track
(offline). Use Pixabay-licensed audio (no attribution required)."""
import sys, json, subprocess, tempfile, shutil, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PY = str(ROOT / ".venv-audio" / "bin" / "python")   # persistent madmom+librosa venv (setup-audio-venv.sh)
BEATMAPS = ROOT / "assets" / "beatmaps"
MUSIC = ROOT / "assets" / "private" / "music"
CATALOG = ROOT / "assets" / "tracks" / "catalog.json"

# vibe -> edit-grammar music profile (src/story/grammar.ts) — drives cadence when un-gated.
VIBE_PROFILE = {"edm": "edm", "chill": "lofi", "cinematic": "cinematic", "feelgood": "pop"}


def main() -> None:
    if len(sys.argv) < 4 or sys.argv[3] not in VIBE_PROFILE:
        print(f"usage: add_track.py <mp3|url> <id> <{'|'.join(VIBE_PROFILE)}> [title] [regions,csv]", file=sys.stderr)
        sys.exit(2)
    src, tid, vibe = sys.argv[1], sys.argv[2], sys.argv[3]
    title = sys.argv[4] if len(sys.argv) > 4 else tid
    # Destination keywords (csv) — the AI pick matches the trip's destination against these, so the
    # music matches WHERE the group went. Omit for mood-only tracks (picked by vibe/profile).
    regions = [r.strip().lower() for r in sys.argv[5].split(",") if r.strip()] if len(sys.argv) > 5 else []
    for d in (BEATMAPS, MUSIC, CATALOG.parent):
        d.mkdir(parents=True, exist_ok=True)

    mp3 = MUSIC / f"{tid}.mp3"
    if src.startswith("http"):
        print(f"downloading {src} …", file=sys.stderr)
        urllib.request.urlretrieve(src, mp3)
    else:
        shutil.copyfile(src, mp3)

    with tempfile.TemporaryDirectory() as tmp:
        st, mm = Path(tmp) / "st.json", Path(tmp) / "mm.json"
        subprocess.run([PY, str(ROOT / "scripts" / "analyze_structure.py"), str(mp3), str(st)], check=True, cwd=ROOT)
        subprocess.run([PY, str(ROOT / "scripts" / "analyze_madmom.py"), str(mp3), str(mm)], check=True, cwd=ROOT)
        structure, madmom = json.load(open(st)), json.load(open(mm))

    # madmom's beats/downbeats are tighter for cut-on-beat; keep librosa's structure/drop/energy.
    beatmap = dict(structure)
    beatmap["beats"] = madmom["beats"]
    beatmap["downbeats"] = madmom["downbeats"]
    beatmap["bpm"] = madmom["bpm"]
    dbs = madmom["downbeats"]
    beatmap["phraseBoundaries"] = dbs[::8] if len(dbs) >= 8 else dbs
    json.dump(beatmap, open(BEATMAPS / f"{tid}.json", "w"))

    catalog = json.load(open(CATALOG)) if CATALOG.exists() else []
    catalog = [c for c in catalog if c.get("id") != tid]
    catalog.append({
        "id": tid, "title": title, "vibe": vibe, "profile": VIBE_PROFILE[vibe],
        "file": f"{tid}.mp3", "beatmap": f"{tid}.json", "bpm": madmom["bpm"],
        "durationSec": structure.get("durationSec"), "dropSec": structure.get("dropSec"),
        "regions": regions,
        "source": "pixabay", "license": "Pixabay License",
    })
    json.dump(sorted(catalog, key=lambda c: (c["vibe"], c["id"])), open(CATALOG, "w"), indent=2)
    print(f"✓ added {tid}  vibe={vibe}→{VIBE_PROFILE[vibe]}  {madmom['bpm']}bpm  "
          f"drop@{structure.get('dropSec')}s  {len(beatmap['beats'])} beats  "
          f"regions={regions or '—'}  ({len(catalog)} in catalog)")


if __name__ == "__main__":
    main()
