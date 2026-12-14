"""Job lifecycle routes: status, kick off ingest, customize, fetch preview, and the
'add more photos' endpoint (presigned PUTs for user camera-roll uploads)."""
from __future__ import annotations
from fastapi import APIRouter, Body, Depends, HTTPException, Response
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession
from ..db import get_db
from ..models import Job, User
from ..auth import current_user
import json
import os
from datetime import datetime, timedelta
import tempfile
from pathlib import Path
from ..schemas import (
    JobResponse, CustomizeRequest, PreviewResponse, AddMediaResponse, PresignedUpload,
    SelectionEditsRequest, GridItemOut, StatsResponse,
)
from ..state import JobState, transition
from ..services import storage
from ..queue.client import enqueue
from ..services.track import track, REF_COOKIE

router = APIRouter(prefix="/jobs", tags=["jobs"])


async def _get(db: AsyncSession, job_id: str) -> Job:
    job = await db.get(Job, job_id)
    if not job:
        raise HTTPException(404, "job not found")
    return job


@router.get("/{job_id}", response_model=JobResponse)
async def get_job(job_id: str, db: AsyncSession = Depends(get_db)) -> JobResponse:
    job = await _get(db, job_id)
    resp = JobResponse.model_validate(job)
    if job.preview_key:
        resp.preview_url = storage.presign_get(job.preview_key)
    if job.hd_key and job.state == JobState.rendered:
        resp.download_url = storage.presign_get(job.hd_key)
    return resp


@router.post("/{job_id}/ingest", response_model=JobResponse)
async def start_ingest(job_id: str, db: AsyncSession = Depends(get_db)) -> JobResponse:
    """Enqueue the pipeline: ingest → plan → preview. Idempotent for an uploaded job."""
    job = await _get(db, job_id)
    if job.state != JobState.uploaded:
        raise HTTPException(409, f"cannot ingest from state {job.state}")
    await enqueue("ingest_job", job.id)
    return JobResponse.model_validate(job)


@router.post("/{job_id}/customize", response_model=JobResponse)
async def customize(job_id: str, body: CustomizeRequest, db: AsyncSession = Depends(get_db)) -> JobResponse:
    """AI pre-fills these; the user may override template/music/length. Re-previews."""
    job = await _get(db, job_id)
    if body.template is not None:
        job.template = body.template
    if body.music is not None:
        job.music = body.music
    if body.length is not None:
        job.length = body.length
    await db.commit()
    # Re-flow the EditPlan + re-render the preview around the new choices.
    if job.state in (JobState.planned, JobState.previewed):
        await enqueue("plan_story", job.id)
    return JobResponse.model_validate(job)


@router.get("/{job_id}/grid", response_model=list[GridItemOut])
async def selection_grid(job_id: str, db: AsyncSession = Depends(get_db)) -> list[GridItemOut]:
    """The Advanced selection grid: every media item with the AI's include/exclude + must-
    includes pre-marked, plus a presigned thumbnail URL. Available once the first cut is
    planned."""
    job = await _get(db, job_id)
    # `ingested` is now a real, useful state: prepare_shots has written a candidate grid and
    # thumbnails with no model run, and that IS the picker. Only a job with nothing extracted yet
    # has nothing to show.
    if job.state == JobState.uploaded:
        raise HTTPException(409, "grid not ready")
    with tempfile.TemporaryDirectory() as tmp:
        local = Path(tmp) / "grid.json"
        try:
            storage.download(f"plans/{job_id}/grid.json", str(local))
        except Exception:  # noqa: BLE001 — missing artifact is "not yet", not a server fault
            raise HTTPException(409, "grid not ready") from None
        items = json.loads(local.read_text())
    # SELF-HEAL from the film: the FILM is the truth about what's in the reel and in what order.
    # Grids written before 2026-07-27 were built from the full curation (~60 moments on a big
    # trip) instead of the trimmed cut — the editor then showed 63 tiles "selected" over a
    # 36-shot reel and told the user to "remove 27". Deriving included/order from film.json here
    # fixes every EXISTING reel without regeneration; freshly-written grids already match.
    film_json = _plan_artifact(job_id, "film.json")
    if film_json:
        order = [s["mediaId"] for s in film_json.get("segments", []) if s.get("mediaId")]
        if order:
            pos = {m: i for i, m in enumerate(order)}
            for it in items:
                it["included"] = it["mediaId"] in pos
            # NOTE: order is NOT touched — the strip stays chronological (buildSelectionGrid sorts
            # it); only "is this shot in the reel" is healed from the film.

    # YOUR OWN PHOTOS ARE NEVER HIDDEN — healed here too, so reels planned before this rule get it
    # without a re-roll. The engine tags uploads at ingest now, but older timelines don't carry the
    # tag; `extra_media_keys` is the authoritative list of what the user added either way.
    added_names = {Path(k).name for k in filter(None, (job.extra_media_keys or "").split(","))}
    if added_names:
        for it in items:
            if (it.get("file") or "") in added_names:
                it["greyed"] = False
                it["dropReason"] = None
                it["mine"] = True

    out = [
        GridItemOut.model_validate({
            **it,
            "thumb_url": storage.presign_get(f"thumbs/{job_id}/{it['mediaId']}.jpg"),
            # Presigning doesn't check the object exists — a job planned before previews/ existed
            # simply 404s this specific request, and the tap-to-focus modal falls back to thumb_url.
            "preview_url": storage.presign_get(f"previews/{job_id}/{it['mediaId']}.jpg"),
        })
        for it in items
    ]
    # STAGED UPLOADS, FIRST IN THE STRIP. Photos added from the camera roll live in
    # `extra_media_keys` until the next re-roll merges them. They carry no capture time yet — a
    # WhatsApp/Google Photos re-encode strips EXIF — so there is no chronological slot to put them
    # in, and appending them left the user scrolling 40 tiles to check what they'd just added.
    # Front of the strip, next to the + button: zero scrolling to see (or remove) them.
    # WHICH PHOTOS SPEAK. A caption only reaches the reel if its photo is IN the cut — so the strip
    # has to show which ones carry a chat message BEFORE you choose, or you cut the reel's voice out
    # without knowing. grid.json only knows the captions of shots that happened to be in the cut
    # when it was written; the ledger knows every message this reel has accepted, keyed by file.
    _ledger = _plan_artifact(job_id, "captions.json") or {}
    if _ledger:
        for it in out:
            if not it.caption:
                hit = _ledger.get(it.file or "")
                if isinstance(hit, dict) and hit.get("text"):
                    it.caption = hit["text"]

    # THE AI'S OWN RANKING, so "make it 60s" can add the shots the planner would have added.
    # curation.json holds the full curation in the planner's order — the cut is its head, and
    # `reserve` is what it kept back for exactly this. Without it the editor had no idea which
    # unselected photo was the next-best one, so a longer reel changed a number and nothing else.
    _cur = _plan_artifact(job_id, "curation.json") or {}
    _ranked = [m.get("mediaId") for m in (_cur.get("moments") or [])] \
        + [m.get("mediaId") for m in (_cur.get("reserve") or [])]
    _rank = {mid: i for i, mid in enumerate(_ranked) if mid}
    for it in out:
        it.ai_rank = _rank.get(it.mediaId)

    # Where the placement pass (or the user) decided each added photo goes.
    try:
        _edits_now = json.loads(job.edits_json) if job.edits_json else {}
    except ValueError:
        _edits_now = {}
    _placements = _edits_now.get("placements") or {}
    _zoom_focus = _edits_now.get("zoom_focus") or {}
    for it in out:
        zf = _zoom_focus.get(it.mediaId)
        if isinstance(zf, dict) and "x" in zf and "y" in zf:
            it.zoom_focus = {"x": zf["x"], "y": zf["y"]}
    _day_of = {(it.get("file") or ""): (it.get("timestamp") or "")[:10] for it in items}
    _ts_of: dict[str, str] = {}
    for it in items:
        f, ts = it.get("file") or "", it.get("timestamp")
        if f and ts:
            try:
                _ts_of[f] = (datetime.fromisoformat(str(ts).replace("Z", "+00:00")) + timedelta(seconds=1)).isoformat()
            except ValueError:
                _ts_of[f] = str(ts)
    for it in out:
        anchor = _placements.get(it.file or "")
        if anchor:
            it.placed_after = anchor
            it.placed_day = _day_of.get(anchor) or None

    # "Already merged" means IN THE TIMELINE — not merely "in the grid". The grid only lists shots
    # that passed the quality gates, so an upload ingest had already seen and DROPPED (a real
    # duplicate, a screenshot) looked un-merged: it came back here as a `staged:` placeholder
    # pointing at the multi-MB original — a blank tile on a phone, forever, which also kept the
    # wizard's Create button waiting on a merge that had long since happened.
    _tl = _plan_artifact(job_id, "timeline.json") or {}
    known = {(it.get("file") or "") for it in items} | {m.get("file") or "" for m in _tl.get("media", [])}
    seen: set[str] = set()
    staged: list[GridItemOut] = []
    for key in filter(None, (job.extra_media_keys or "").split(",")):
        name = Path(key).name
        if name in known or name in seen:
            continue
        seen.add(name)
        _anchor = _placements.get(name)
        # A PLACED photo carries the time it will actually get (its anchor's, a beat later), so it
        # sorts into the trip like any other shot. Without this it had a place and still showed up
        # in a lump at the front — the answer existed, the strip just didn't use it.
        _at = _ts_of.get(_anchor or "")
        staged.append(GridItemOut.model_validate({
            "mediaId": f"staged:{name}", "file": name, "included": True, "mustInclude": True,
            "greyed": False, "staged": True, "mine": True,
            "placed_after": _anchor, "placed_day": (_day_of.get(_anchor or "") or None),
            "timestamp": _at,
            "thumb_url": storage.presign_get(key, content_type="image/jpeg"),
        }))

    # Placed uploads take their slot in the timeline; anything the model couldn't place stays at the
    # front, where it's easy to find and place by hand.
    placed = [s for s in staged if s.timestamp]
    unplaced = [s for s in staged if not s.timestamp]
    if placed:
        merged = out[:]
        for sg in sorted(placed, key=lambda x: x.timestamp or ""):
            at = next((i for i, it in enumerate(merged) if (it.timestamp or "") > (sg.timestamp or "")), len(merged))
            merged.insert(at, sg)
        out = merged
    return unplaced + out


@router.get("/{job_id}/progress")
async def job_progress(job_id: str, db: AsyncSession = Depends(get_db)) -> dict:
    """Real pipeline progress {pct, label} written by the worker as each step starts. Falls
    back to a state-derived value if no progress file exists yet."""
    job = await _get(db, job_id)
    st = job.state.value if hasattr(job.state, "value") else str(job.state)
    fallback = {
        "uploaded": (5, "Queued"), "ingested": (15, "Reading your trip"),
        "planned": (85, "Rendering your reel"), "previewed": (100, "Ready"),
        "paid": (100, "Ready"), "rendered": (100, "Ready"), "failed": (100, "Failed"),
    }.get(st, (5, "Starting"))
    # A reel that exists is done, whatever the progress file last said: the render writes its
    # "99%" step and nothing writes 100 after it, so a ready job used to answer "Rendering your
    # reel · 99%" forever — exactly what a page that missed the state change then showed.
    if st in ("previewed", "paid", "rendered"):
        return {"pct": 100, "label": "Ready", "state": st}
    try:
        with tempfile.TemporaryDirectory() as tmp:
            local = Path(tmp) / "p.json"
            storage.download(f"plans/{job_id}/progress.json", str(local))
            p = json.loads(local.read_text())
        return {"pct": p.get("pct", fallback[0]), "label": p.get("label", fallback[1]), "state": st}
    except Exception:  # noqa: BLE001
        return {"pct": fallback[0], "label": fallback[1], "state": st}


@router.get("/{job_id}/stats", response_model=StatsResponse)
async def job_stats(job_id: str, db: AsyncSession = Depends(get_db)) -> StatsResponse:
    """Real counts (messages / photos / videos) from the ingested timeline, for the
    generating screen. Returns ready=False until the plan stage has produced it."""
    await _get(db, job_id)
    try:
        with tempfile.TemporaryDirectory() as tmp:
            local = Path(tmp) / "timeline.json"
            storage.download(f"plans/{job_id}/timeline.json", str(local))
            t = json.loads(local.read_text())
    except Exception:  # noqa: BLE001 — not produced yet
        return StatsResponse(ready=False)
    media = t.get("media", [])
    return StatsResponse(
        ready=True,
        messages=len(t.get("messages", [])),
        photos=sum(1 for m in media if m.get("type") == "image"),
        videos=sum(1 for m in media if m.get("type") == "video"),
        kept=sum(1 for m in media if m.get("included")),
    )


@router.post("/{job_id}/select", response_model=JobResponse)
async def select(job_id: str, body: SelectionEditsRequest, db: AsyncSession = Depends(get_db)) -> JobResponse:
    """Advanced selection (Pro): persist the user's edits and re-flow the cut + re-render
    the preview deterministically (no extra LLM call)."""
    job = await _get(db, job_id)
    _assert_editable(job, "refine")
    job.edits_json = _carry_selection(job, _drop_unknown_media(job_id, body)).model_dump_json()
    # Leave `previewed` synchronously (legal rework previewed→planned) so the UI's poll sees the
    # re-cut in progress and stays on the generating screen instead of bouncing to the stale preview.
    job.state = transition(job.state, JobState.planned)
    await db.commit()
    await enqueue("select_job", job.id)
    return JobResponse.model_validate(job)


# Editing is allowed from a finished preview AND from a finished HD (a paid reel can be re-cut;
# the HD is then re-rendered free of charge). It is NOT allowed mid-flight — while a render is
# running there is nothing stable to re-cut from, and the answer the user needs is "wait", not a
# state name.
_EDITABLE = {JobState.previewed, JobState.rendered}


def _carry_selection(job, body: SelectionEditsRequest) -> SelectionEditsRequest:
    """Hand-curation belongs to the REEL, not to one request.

    The editor only sends `pin` when the user touched the tiles this visit. So after hand-picking
    35 shots, simply changing the length to 90s sent `pin: []` — the engine read that as "not
    curated", re-picked freely from the pool and came back with 71 shots the user never chose
    ("again he didn't pick my list"). An empty pin list means "no opinion this time", never "throw
    my selection away", so the stored one is carried forward. Touching the tiles sends the whole
    selection again and overwrites this.
    """
    try:
        prev = json.loads(job.edits_json) if job.edits_json else {}
    except ValueError:
        prev = {}
    keep: dict = {}
    if not body.pin and prev.get("pin"):
        keep["pin"] = list(prev["pin"])
        keep["exclude"] = list(body.exclude or prev.get("exclude") or [])
    # THE STARRED SHOT IS THE SAME STORY. The editor sends `feature` only when the user re-stars
    # something this visit, so after starring the birthday photo, the next re-roll sent nothing and
    # the AI re-picked the hero from scratch — the drop landed on whatever Gemini liked that run
    # ("the drop was not on the birthday"). A star is a standing instruction, not a one-off.
    if not body.feature and prev.get("feature"):
        keep["feature"] = prev["feature"]
    if not body.order and prev.get("order"):
        keep["order"] = list(prev["order"])
    if not body.placements and prev.get("placements"):
        keep["placements"] = dict(prev["placements"])
    # TAP-TO-FOCUS IS A STANDING INSTRUCTION TOO — same story as feature/placements: the editor
    # only sends `zoom_focus` when a shot's focus point changed THIS visit, so without carrying it
    # forward, changing the length would silently un-zoom every shot the user had already tapped.
    if not body.zoom_focus and prev.get("zoom_focus"):
        keep["zoom_focus"] = dict(prev["zoom_focus"])
    # Director mode and its stars/in-point are standing instructions like the ones above.
    if not body.highlights and prev.get("highlights"):
        keep["highlights"] = list(prev["highlights"])
    if body.mode is None and prev.get("mode"):
        keep["mode"] = prev["mode"]
    if body.music_start_sec is None and prev.get("music_start_sec") is not None:
        keep["music_start_sec"] = prev["music_start_sec"]
    return body.model_copy(update=keep) if keep else body


def _drop_unknown_media(job_id: str, body: SelectionEditsRequest) -> SelectionEditsRequest:
    """Strip selection ids that name no media on this reel.

    THE SERVER IS THE CHOKE POINT. A photo added in the picker is `staged:<filename>` in the grid
    until ingest merges it and gives it a real id; one client sent those placeholders as pins, the
    planner made a bare moment for each, and the render died on media that did not exist — the user
    waited two minutes for "unexpected error". The web app no longer does that, but a phone running
    a cached bundle still might, and the next client will be written by someone who doesn't know
    this rule. So the API refuses the ids rather than trusting the caller.

    An emptied `pin` is left EMPTY, which `_carry_selection` reads as "no opinion" — the AI picks
    and the reel is still made. The files themselves are not lost: ingest merges user uploads into
    the timeline under real ids, and the planner prioritises them.
    """
    timeline = _plan_artifact(job_id, "timeline.json")
    real = {m["id"] for m in (timeline or {}).get("media", []) if m.get("id")}
    if not real:
        return body          # no timeline yet (or unreadable) — nothing to validate against
    upd: dict = {}
    for field in ("pin", "exclude", "order", "highlights"):
        ids = getattr(body, field, None)
        if not ids:
            continue
        keep = [i for i in ids if i in real]
        if len(keep) != len(ids):
            gone = [i for i in ids if i not in real]
            print(f"job {job_id}: dropped {len(gone)} unknown id(s) from {field} — "
                  f"{', '.join(map(str, gone[:5]))}{', …' if len(gone) > 5 else ''}", flush=True)
            upd[field] = keep
    if body.feature and body.feature not in real:
        print(f"job {job_id}: dropped unknown feature id {body.feature}", flush=True)
        upd["feature"] = None
    if body.zoom_focus:
        keep_zf = {k: v for k, v in body.zoom_focus.items() if k in real}
        if len(keep_zf) != len(body.zoom_focus):
            print(f"job {job_id}: dropped {len(body.zoom_focus) - len(keep_zf)} unknown "
                  f"zoom_focus id(s)", flush=True)
            upd["zoom_focus"] = keep_zf
    return body.model_copy(update=upd) if upd else body


def _length_sec(job) -> int | None:
    """The reel length the user picked, which lives in their edits rather than on the row."""
    try:
        v = (json.loads(job.edits_json) if job.edits_json else {}).get("length_sec")
        return int(v) if v else None
    except (ValueError, TypeError):
        return None


def _assert_editable(job, verb: str) -> None:
    if job.state in _EDITABLE:
        return
    if job.state == JobState.paid:
        raise HTTPException(409, "Your HD file is rendering right now — try again in a minute.")
    if job.state == JobState.failed:
        raise HTTPException(409, "This reel didn\u2019t finish, so there\u2019s nothing to edit.")
    raise HTTPException(409, f"Your reel is still being made — you can {verb} as soon as it\u2019s ready.")


_IMAGE_EXT = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".heic"}


def _film_media_urls(job_id: str, ids: set, mm: dict, mime: dict) -> dict:
    # One HEAD decides for the whole job whether preview variants exist (older jobs don't).
    first_img = next((m for m in sorted(ids) if m in mm and Path(mm[m]).suffix.lower() in _IMAGE_EXT), None)
    has_previews = bool(first_img) and storage.exists(f"previews/{job_id}/{first_img}.jpg")
    urls: dict = {}
    for mid in ids:
        if mid not in mm:
            continue
        suffix = Path(mm[mid]).suffix.lower()
        if has_previews and suffix in _IMAGE_EXT:
            urls[mid] = storage.presign_get(f"previews/{job_id}/{mid}.jpg", content_type="image/jpeg")
        else:
            urls[mid] = storage.presign_get(f"media/{job_id}/{Path(mm[mid]).name}",
                                            content_type=mime.get(suffix, "application/octet-stream"))
    return urls


def _plan_artifact(job_id: str, name: str) -> dict | None:
    """A JSON artifact from plans/{job_id}/ in R2, or None if it isn't there (yet)."""
    with tempfile.TemporaryDirectory() as tmp:
        p = Path(tmp) / name
        try:
            storage.download(f"plans/{job_id}/{name}", str(p))
            return json.loads(p.read_text())
        except Exception:  # noqa: BLE001
            return None


@router.get("/{job_id}/film")
async def film(job_id: str, db: AsyncSession = Depends(get_db)) -> dict:
    """Everything the browser needs to PLAY the reel live via @remotion/player: the compiled
    film (frame-exact — the same JSON the mp4 renders from), a signed URL per media item, and
    a streamable soundtrack URL. This is the Instagram-style editing loop: a re-roll only
    re-flows + compiles (seconds); the mp4 keeps rendering in the background for share/export."""
    await _get(db, job_id)
    film_json = _plan_artifact(job_id, "film.json")
    mm = _plan_artifact(job_id, "mediamap.json")
    if not film_json or not mm:
        raise HTTPException(409, "film not compiled yet")
    meta = _plan_artifact(job_id, "render-meta.json") or {}
    ep = _plan_artifact(job_id, "editplan.json") or {}
    ids = {s["mediaId"] for s in film_json.get("segments", []) if s.get("mediaId")}
    ids |= {s["natSound"]["mediaId"] for s in film_json.get("segments", [])
            if s.get("natSound") and s["natSound"].get("mediaId")}
    mime = {
        ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp",
        ".gif": "image/gif", ".heic": "image/heic", ".mp4": "video/mp4", ".mov": "video/quicktime",
        ".m4v": "video/mp4", ".webm": "video/webm", ".opus": "audio/ogg", ".ogg": "audio/ogg",
        ".m4a": "audio/mp4", ".mp3": "audio/mpeg", ".aac": "audio/aac",
    }
    return {
        "film": film_json,
        "width": ep.get("width", 1080), "height": ep.get("height", 1920),
        # mediamap values are the RENDERER's staticFile paths ("media/<file>"); the R2 key is
        # media/{job}/<file> — take the basename or the prefix doubles up (404s → black frames).
        # Images serve the ~1280px preview variant when the plan produced one: a phone can't
        # composite 12MP originals at 30fps, and a stalling timeline drags the music with it.
        "media": _film_media_urls(job_id, ids, mm, mime),
        "music_url": f"/jobs/{job_id}/music-audio",     # relative — the web client joins its API base
        "music_start_sec": meta.get("musicStartSec", 0),
        "plan_version": meta.get("planVersion", 0),
    }


@router.get("/{job_id}/music-audio")
async def music_audio(job_id: str, db: AsyncSession = Depends(get_db)):
    """Stream the reel's soundtrack for the live preview. Catalog tracks AND user uploads both
    end up as files under the engine's private music dir (select stages custom uploads there),
    and the API shares the box with the worker, so this is a plain local read."""
    from fastapi.responses import FileResponse
    from ..config import get_settings
    await _get(db, job_id)
    ep = _plan_artifact(job_id, "editplan.json")
    rel = (ep or {}).get("music")
    if not rel:
        raise HTTPException(404, "no soundtrack on this reel")
    mp3 = (Path(get_settings().render_engine_dir) / "assets" / "private" / rel).resolve()
    base = (Path(get_settings().render_engine_dir) / "assets" / "private").resolve()
    if not str(mp3).startswith(str(base)) or not mp3.is_file():
        raise HTTPException(404, "soundtrack file missing")
    return FileResponse(str(mp3), media_type="audio/mpeg")


@router.get("/{job_id}/preview", response_model=PreviewResponse)
async def preview(job_id: str, db: AsyncSession = Depends(get_db)) -> PreviewResponse:
    job = await _get(db, job_id)
    if not job.preview_key:
        raise HTTPException(409, "preview not ready")
    return PreviewResponse(url=storage.presign_get(job.preview_key))


@router.post("/{job_id}/media", response_model=AddMediaResponse)
async def add_media(job_id: str, filenames: list[str], db: AsyncSession = Depends(get_db)) -> AddMediaResponse:
    """Add more photos AFTER the .zip (the critical hero shots from the camera roll).
    Returns a presigned PUT per file; on upload they're EXIF-merged into the Timeline and
    the EditPlan re-flows. Solo v1 — the same endpoint backs a future collection link, so
    keys live under a per-job 'extra/' prefix that a contributor token can later scope."""
    job = await _get(db, job_id)
    uploads: list[PresignedUpload] = []
    keys: list[str] = list(filter(None, (job.extra_media_keys or "").split(",")))
    for name in filenames:
        key = f"extra/{job.id}/{name}"
        keys.append(key)
        uploads.append(PresignedUpload(filename=name, upload_url=storage.presign_put(key)))
    job.extra_media_keys = ",".join(keys)
    await db.commit()
    # Do NOT merge yet — the client still has to PUT these files to storage. The editor calls
    # POST /{id}/merge once the uploads finish, which re-plans with the new media folded in.
    return AddMediaResponse(job_id=job.id, uploads=uploads)


def _reset_progress(job_id: str, label: str) -> None:
    """Put the progress file back to the start of a new phase. Best-effort, like the worker's."""
    try:
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
            json.dump({"pct": 3, "label": label}, f)
            tmp = f.name
        storage.upload(tmp, f"plans/{job_id}/progress.json", "application/json")
        os.remove(tmp)
    except Exception:  # noqa: BLE001 — never fail a create over a progress file
        pass


class PastedChat(BaseModel):
    text: str = ""


_PASTED_MAX = 60_000   # ~600 messages — far more than "a few highlights", small enough to never hurt


@router.put("/{job_id}/chat", response_model=JobResponse)
async def set_pasted_chat(job_id: str, body: PastedChat, db: AsyncSession = Depends(get_db)) -> JobResponse:
    """A FEW OF THE GROUP'S MESSAGES, pasted — not the whole chat. The user long-presses messages
    in WhatsApp → Copy (WhatsApp includes time + sender when several are copied) and pastes them
    here; the planner reads them exactly like an export's chat, so they become captions on the
    photos taken around the same time. Far less to hand a stranger than a full export, and the
    user sees every word they share. Photos reels only, before Create (the plan reads it then).
    Empty text removes it. Deleted with the photos after the retention window."""
    job = await _get(db, job_id)
    if job.has_chat:
        raise HTTPException(409, "this reel already has its chat export")
    if job.state not in (JobState.uploaded, JobState.ingested):
        raise HTTPException(409, "messages can be added before the reel is created")
    key = f"chats/{job_id}.txt"
    text = body.text.replace("\r\n", "\n").strip()[:_PASTED_MAX]
    if text:
        with tempfile.NamedTemporaryFile("w", suffix=".txt", encoding="utf-8", delete=False) as f:
            f.write(text + "\n")
        try:
            storage.upload(f.name, key, "text/plain; charset=utf-8")
        finally:
            os.unlink(f.name)
    else:
        try:
            storage.delete(key)
        except Exception:  # noqa: BLE001 — nothing to remove
            pass
    return JobResponse.model_validate(job)


@router.post("/{job_id}/create", response_model=JobResponse)
async def create_reel(job_id: str, body: SelectionEditsRequest, db: AsyncSession = Depends(get_db)) -> JobResponse:
    """The user has picked their shots and a track — NOW do the expensive part.

    Second half of the design-canvas flow. Everything before this point is free (ingest +
    thumbnails, ~2s); this is where the brief, captions, hero detection, face pass and the render
    happen, against the selection the user actually chose rather than a guess made before they
    were asked.
    """
    job = await _get(db, job_id)
    if job.state not in (JobState.ingested, JobState.previewed, JobState.rendered):
        raise HTTPException(409, f"not ready to create from state {job.state}")
    job.edits_json = _carry_selection(job, _drop_unknown_media(job_id, body)).model_dump_json()
    if job.state == JobState.ingested:
        job.state = transition(job.state, JobState.planned)
        # THE WAIT STARTS OVER HERE. prepare_shots finishes at 100% ("ready to pick your shots"),
        # and the reel page's progress only ever climbs — so without this reset the very first
        # reading of the real wait was 93%, with every stage already ticked off.
        _reset_progress(job_id, "Starting your reel")
    await db.commit()
    # DIRECTOR MODE SKIPS THE PLAN. The user ordered the shots; the picker's prepare pass already
    # made the timeline, thumbnails and face data, so the cut can start at once — no model, no
    # ~25s plan stage (measured). The story path keeps the full plan.
    ej = json.loads(job.edits_json or "{}")
    if ej.get("mode") == "director" and _plan_artifact(job_id, "timeline.json"):
        await enqueue("select_job", job.id)
    else:
        await enqueue("plan_story", job.id)
    return JobResponse.model_validate(job)


@router.post("/{job_id}/viewed")
async def clip_viewed(job_id: str, response: Response, db: AsyncSession = Depends(get_db)) -> dict:
    """A shared reel was opened. Also drops a first-party cookie naming the clip, so if this
    visitor goes on to make their own reel we can join the two — which is the single number that
    decides whether this product grows by itself or needs paid traffic."""
    await track(db, "clip_view", job_id=job_id)
    response.set_cookie(REF_COOKIE, job_id, max_age=30 * 86400, httponly=True,
                        secure=True, samesite="lax", path="/")
    return {"ok": True}


@router.post("/{job_id}/media/place", response_model=JobResponse)
async def place_staged_media(job_id: str, db: AsyncSession = Depends(get_db)) -> JobResponse:
    """Uploads have landed — work out where they belong, now rather than at the next re-cut.

    Separate from /media because the client PUTs straight to storage: only the browser knows when
    the bytes are actually there. Fire-and-forget; the editor polls the grid for the answer.
    """
    job = await _get(db, job_id)
    if job.extra_media_keys:
        # Before the first cut there is no film to place anything INTO — re-run the free prepare
        # pass instead, which re-ingests (EXIF puts the new photos where they belong) and rewrites
        # the grid. Costs ~10s and no model call; the picker polls the grid for the answer.
        await enqueue("prepare_shots" if job.state == JobState.ingested else "place_added_media", job.id)
    return JobResponse.model_validate(job)


@router.delete("/{job_id}/media", response_model=JobResponse)
async def remove_staged_media(job_id: str, filename: str, db: AsyncSession = Depends(get_db)) -> JobResponse:
    """Un-add a photo that hasn't been folded into the reel yet. Staged uploads sit in
    `extra_media_keys` until the next re-roll merges them, so removing one is just dropping its
    key — nothing has touched the timeline yet. Without this, an accidental add was stuck in the
    strip (marked NEW, untappable) until it landed in the film."""
    job = await _get(db, job_id)
    keys = [k for k in filter(None, (job.extra_media_keys or "").split(","))]
    kept = [k for k in keys if Path(k).name != filename]
    if len(kept) == len(keys):
        raise HTTPException(404, "no staged photo by that name")
    job.extra_media_keys = ",".join(kept)
    await db.commit()
    # The bytes stay in storage on purpose: un-adding is a decision about the REEL, not a delete.
    # Keeping them means re-picking the same photo later is instant and can never fail.
    return JobResponse.model_validate(job)


@router.post("/{job_id}/merge", response_model=JobResponse)
async def merge_media(
    job_id: str,
    edits: SelectionEditsRequest | None = Body(None),
    db: AsyncSession = Depends(get_db),
) -> JobResponse:
    """Client finished uploading added camera-roll photos → re-plan so they fold into the cut.
    Mirrors /select's synchronous previewed→planned so the UI stays on the generating screen
    instead of bouncing back to the stale preview. `edits` (optional) carries the editor's current
    length/soundtrack so re-planning doesn't revert an unsaved custom cut back to the default —
    the re-plan re-applies them (see plan_story → select_job)."""
    job = await _get(db, job_id)
    _assert_editable(job, "add photos")
    if edits is not None:
        job.edits_json = _carry_selection(job, _drop_unknown_media(job_id, edits)).model_dump_json()
    job.state = transition(job.state, JobState.planned)
    await db.commit()
    await enqueue("merge_added_media", job.id)
    return JobResponse.model_validate(job)


@router.post("/{job_id}/closing", response_model=JobResponse)
async def set_closing(job_id: str, end_line: str = Body(..., embed=True), db: AsyncSession = Depends(get_db)) -> JobResponse:
    """Fast path for changing ONLY the closing-card text. The closing card is always the same length
    (2 bars), so swapping its text can't change the cut — we patch the existing EditPlan and re-render,
    with NO re-plan and NO re-flow (no Gemini, curation, face detection, or music re-fit). Adding or
    removing the card, or any other edit, still goes through /select."""
    job = await _get(db, job_id)
    _assert_editable(job, "restyle")
    # Persist into edits_json so a later re-roll / add-photos keeps the line.
    ej = json.loads(job.edits_json) if job.edits_json else {}
    ej["end_line"] = end_line
    job.edits_json = json.dumps(ej)
    job.state = transition(job.state, JobState.planned)
    await db.commit()
    await enqueue("restyle_closing", job.id)
    return JobResponse.model_validate(job)


@router.post("/{job_id}/claim", response_model=JobResponse)
async def claim(job_id: str, db: AsyncSession = Depends(get_db), user: User | None = Depends(current_user)) -> JobResponse:
    """Tie an anonymous reel to the signed-in user (so it shows in My reels + can be re-downloaded
    later). No-op if already owned or nobody's signed in. Backs the 'sign in to save your reel' nudge."""
    job = await _get(db, job_id)
    if user and job.user_id is None:
        job.user_id = user.id
        await db.commit()
    return JobResponse.model_validate(job)


@router.post("/{job_id}/music/analyze", status_code=202)
async def analyze_music(job_id: str, filename: str, db: AsyncSession = Depends(get_db)) -> dict:
    """The song's PUT has finished: analyse its beats now, in the background, while the user is
    still in the wizard — so Create doesn't pay for it (cached by content hash; see tasks)."""
    job = await _get(db, job_id)
    await enqueue("analyze_music", job.id, Path(filename).name)
    return {"queued": True}


@router.post("/{job_id}/music", response_model=PresignedUpload)
async def upload_music(job_id: str, filename: str, db: AsyncSession = Depends(get_db)) -> PresignedUpload:
    """Presigned PUT for a user-supplied soundtrack (their own song). On re-roll with
    vibe='upload' + custom_music=<filename> the worker analyses it (beats/structure) and scores
    the reel to it. The user attests they hold the rights (UI checkbox)."""
    job = await _get(db, job_id)
    key = f"extra/{job.id}/music/{filename}"
    return PresignedUpload(filename=filename, upload_url=storage.presign_put(key, "audio/mpeg"))
