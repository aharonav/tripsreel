"""The soundtrack catalog: what the editor shows in the track picker, plus audio streaming so a
user can actually HEAR a track before choosing it. The catalog + mp3s live with the engine (they're
pre-analysed offline by scripts/add_track.py), so we read them straight off disk."""
from __future__ import annotations
import json
from pathlib import Path
from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse
from ..config import get_settings

router = APIRouter(prefix="/tracks", tags=["tracks"])

# Human labels for the edit-grammar profiles — what the picker shows as a track's style.
STYLE = {"edm": "Dance", "pop": "Feel-good", "lofi": "Chill", "cinematic": "Cinematic"}


def _engine() -> Path:
    return Path(get_settings().render_engine_dir)


def _catalog() -> list[dict]:
    f = _engine() / "assets" / "tracks" / "catalog.json"
    try:
        return json.loads(f.read_text())
    except Exception:  # noqa: BLE001 — no catalog = no picker, not a 500
        return []


@router.get("")
async def list_tracks() -> list[dict]:
    """Every track the user can choose. `regions` becomes a short "matches" hint so the picker can
    show WHY the AI would pick it for a given trip (samba → Brazil)."""
    out = []
    for t in _catalog():
        regions = t.get("regions") or []
        out.append({
            "id": t["id"],
            "title": t["title"],
            "style": STYLE.get(t.get("profile", ""), "Dance"),
            "bpm": round(t.get("bpm") or 0),
            "duration_sec": round(t.get("duration_sec") or t.get("durationSec") or 0),
            # A couple of representative places, for the "great for …" hint. Empty = works anywhere.
            "matches": [r.title() for r in regions[:3]],
        })
    return out


@router.get("/{track_id}/audio")
async def track_audio(track_id: str) -> FileResponse:
    """Stream a track so the picker can preview it. Ids come from the catalog, and we resolve the
    filename from there (never from the url) so a path can't be traversed in."""
    entry = next((t for t in _catalog() if t["id"] == track_id), None)
    if not entry:
        raise HTTPException(404, "unknown track")
    mp3 = _engine() / "assets" / "private" / "music" / Path(entry["file"]).name
    if not mp3.is_file():
        raise HTTPException(404, "track audio missing")
    return FileResponse(str(mp3), media_type="audio/mpeg")
