"""The pipeline tasks, chained off the Redis/ARQ queue. Each updates job state through the
state machine and enqueues the next step:

  ingest_job ─▶ plan_story ─▶ render_preview        (free tier stops at `previewed`)
  (Stripe unlock) ─▶ render_hd                       (paid)
  merge_added_media ─▶ plan_story                    (user added camera-roll photos)

The heavy lifting lives in the Node engine (repo root): the plan CLI runs
ingest→StoryBrief→Story Engine (`src/cli/plan.ts`); the render CLI runs Remotion
(`scripts/render-film.mjs`). This module orchestrates: pull inputs from S3, shell to the
engine, push outputs back. State writes always go through `transition()`."""
from __future__ import annotations
import json
import subprocess
import os
import tempfile
import zipfile
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from ..db import SessionLocal
from ..models import Job, Clip
from ..state import JobState, transition
from ..services import storage
from ..config import get_settings


async def _set_state(job_id: str, dst: JobState, **fields) -> None:
    async with SessionLocal() as db:
        job = await db.get(Job, job_id)
        if not job:
            return
        job.state = transition(job.state, dst)
        for k, v in fields.items():
            setattr(job, k, v)
        await db.commit()


async def _fail(job_id: str, err: str) -> None:
    async with SessionLocal() as db:
        job = await db.get(Job, job_id)
        if job:
            # A reel that ALREADY has an HD file was paid for. If a later re-edit blows up, put it
            # back on the film it has rather than marking it failed — `failed` hides the download
            # they bought, which turns our bug into their loss.
            paid_before = bool(job.hd_key)
            job.state = transition(job.state, JobState.rendered if paid_before else JobState.failed)
            job.error = err[:500]
            await db.commit()


def _engine_dir() -> Path:
    return Path(get_settings().render_engine_dir)


def _parallel_upload(items: list[tuple[str, str, str]], workers: int = 16) -> None:
    """Upload (src, key, content_type) tuples to storage concurrently — R2 calls are
    latency-bound, so parallelism turns hundreds of round-trips into a few seconds."""
    if not items:
        return
    with ThreadPoolExecutor(max_workers=workers) as ex:
        list(ex.map(lambda a: storage.upload(*a), items))


def _parallel_download(items: list[tuple[str, str]], workers: int = 16) -> None:
    """Download (key, dest) tuples from storage concurrently."""
    if not items:
        return
    with ThreadPoolExecutor(max_workers=workers) as ex:
        list(ex.map(lambda a: storage.download(*a), items))


def _set_progress(job_id: str, pct: int, label: str) -> None:
    """Publish REAL pipeline progress (written as each worker step actually starts) so the
    generating screen reflects what's happening — not a simulated timer."""
    try:
        import os
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
            json.dump({"pct": pct, "label": label}, f)
            p = f.name
        storage.upload(p, f"plans/{job_id}/progress.json", "application/json")
        os.remove(p)
    except Exception:  # noqa: BLE001 — progress is best-effort, never fail the job for it
        pass


def _analyze_beatmap(mp3: Path, out: Path) -> bool:
    """madmom (accurate beats/downbeats) merged over librosa structure → full beatmap JSON, for a
    user-uploaded track. Uses the /tmp/mm analysis venv (same pipeline as scripts/add_track.py).

    CACHED BY CONTENT HASH. The same song was analysed again on every re-roll (~22s each, measured
    on a real reel: 5s librosa + 17s madmom), and the wizard now analyses it the moment it is
    uploaded (analyze_music) — so by the time the user presses Create the answer is already here."""
    import hashlib
    import shutil
    try:
        digest = hashlib.sha1(mp3.read_bytes()).hexdigest()[:20]
        cached = out.parent / f"custom-h{digest}.json"
        if cached.exists():
            shutil.copyfile(cached, out)
            return True
    except OSError:
        cached = None
    try:
        import os
        venv = str(_engine_dir() / ".venv-audio" / "bin" / "python")
        if not os.path.exists(venv):
            print(f"custom beatmap: analysis venv missing at {venv} (run scripts/setup-audio-venv.sh)")
            return False
        with tempfile.TemporaryDirectory() as t:
            st, mm = Path(t) / "st.json", Path(t) / "mm.json"
            ed = str(_engine_dir())
            subprocess.run([venv, "scripts/analyze_structure.py", str(mp3), str(st)], check=True, cwd=ed)
            subprocess.run([venv, "scripts/analyze_madmom.py", str(mp3), str(mm)], check=True, cwd=ed)
            structure = json.loads(st.read_text())
            madmom = json.loads(mm.read_text())
        bm = dict(structure)
        bm["beats"] = madmom["beats"]
        bm["downbeats"] = madmom["downbeats"]
        bm["bpm"] = madmom["bpm"]
        dbs = madmom["downbeats"]
        bm["phraseBoundaries"] = dbs[::8] if len(dbs) >= 8 else dbs
        out.write_text(json.dumps(bm))
        if cached is not None:
            shutil.copyfile(out, cached)
        return True
    except Exception as e:  # noqa: BLE001
        print(f"custom beatmap analysis failed: {e}")
        return False


def _run_node(argv: list[str], capture: bool = False, progress: tuple[Path, "callable"] | None = None,
              no_gemini: bool = False) -> str | None:
    """Run a Node engine CLI in the render-engine repo (where node_modules + src live).
    Passes the Gemini config through so the plan CLI can select the hybrid provider — unless
    `no_gemini`: then the CLI sees no key at all and runs its offline heuristics (director mode:
    the user ordered the shots, so there is no story to ask a model for, and the ~85s it cost).
    `capture` returns stdout — the placement CLI answers with JSON rather than writing a file."""
    import os
    s = get_settings()
    env = dict(os.environ)
    if s.gemini_api_key and not no_gemini:
        env["GEMINI_API_KEY"] = s.gemini_api_key
        env["GEMINI_MODEL"] = s.gemini_model
    if no_gemini:
        env.pop("GEMINI_API_KEY", None)
        env.pop("GOOGLE_API_KEY", None)
    if progress:
        # Poll the file the CLI keeps its fraction-done in, and hand it to the callback.
        pfile, report = progress
        env["RENDER_PROGRESS_FILE"] = str(pfile)
        import time
        proc = subprocess.Popen(argv, cwd=str(_engine_dir()), env=env)
        seen = None
        while proc.poll() is None:
            time.sleep(1.5)
            try:
                frac = float(pfile.read_text().strip())
                if frac != seen:
                    seen = frac
                    report(frac)
            except (OSError, ValueError):
                pass
        if proc.returncode:
            raise subprocess.CalledProcessError(proc.returncode, argv)
        return None
    res = subprocess.run(argv, check=True, cwd=str(_engine_dir()), env=env,
                         capture_output=capture, text=capture)
    return res.stdout if capture else None


MEDIA_EXTS = {".jpg", ".jpeg", ".png", ".heic", ".mp4", ".mov", ".opus", ".m4a"}


def _cache_dir(job_id: str) -> Path:
    """This job's working set on the box's LOCAL SSD.

    Every stage (plan → preview → HD) runs on this one machine, so the media only has to travel
    over the network ONCE. R2 stays the durable store — the cache is pure acceleration, and every
    reader falls back to R2 on a miss, so purging it (or losing the box) is always safe."""
    return Path(get_settings().media_cache_dir) / job_id


def _materialize_export(job: Job, dest: Path) -> tuple[Path, Path, list[str]]:
    """Unpack the export into the local cache and return (chat_txt, media_dir).

    On a warm cache (a re-plan after adding photos, or a re-roll) this skips re-downloading and
    re-unzipping the export — which for a real trip is 100MB+ over the wire, every time."""
    cache = _cache_dir(job.id)
    media_dir = cache / "media"
    media_dir.mkdir(parents=True, exist_ok=True)
    chat_txt = cache / "_chat.txt"

    if job.source_key and str(job.source_key).startswith("photos://"):
        # Photos-first job: no chat export — just the uploaded images (fetched below from
        # extra_media_keys). An empty chat means the timeline is built purely from EXIF/filename
        # dates; no caption/reaction signals, which the engine handles gracefully.
        # …unless the user PASTED a few of the group's messages (PUT /jobs/{id}/chat). Fetched
        # fresh every time, so an edit or a removal before Create is what the plan reads.
        try:
            storage.download(f"chats/{job.id}.txt", str(chat_txt))
        except Exception:  # noqa: BLE001 — none pasted
            chat_txt.write_text("")
    elif not (chat_txt.exists() and any(media_dir.iterdir())):
        # COLD: pull the zip and unpack it. Staged in `dest` (a temp dir) so a half-finished unzip
        # can never leave a partial export sitting in the cache.
        dest.mkdir(parents=True, exist_ok=True)
        zip_path = dest / "chat.zip"
        storage.download(job.source_key, str(zip_path))
        with zipfile.ZipFile(zip_path) as z:
            z.extractall(dest)
        src_txt = next(dest.glob("**/_chat.txt"), None) or next(dest.glob("**/*.txt"))
        for p in dest.rglob("*"):
            if p.is_file() and p.suffix.lower() in MEDIA_EXTS:
                target = media_dir / p.name
                if not target.exists():
                    target.write_bytes(p.read_bytes())
        chat_txt.write_bytes(src_txt.read_bytes())   # last: its presence marks the cache complete

    # User-added camera-roll photos ('add photos') merge into the same dir — only the new ones.
    #
    # A KEY THAT NEVER LANDED MUST NOT KILL THE WHOLE JOB. This is a real failure that happened: a
    # user selected 48 photos on a slow mobile connection, and the sequential upload loop on the
    # client silently stalled after 21 — the job's `extra_media_keys` still named all 48, and this
    # download loop hit a bare `HeadObject 404` on the first missing one, which `ingest_job` turned
    # into a hard failure ("this reel hit a snag") on a job that had 21 perfectly good photos
    # sitting in R2. (The client no longer stalls like that — see api.putAllToS3 — but a partial
    # batch is still possible on a bad connection, and the pipeline should survive it regardless.)
    missing: list[str] = []
    for key in filter(None, (job.extra_media_keys or "").split(",")):
        target = media_dir / Path(key).name
        if target.exists():
            continue
        try:
            storage.download(key, str(target))
        except Exception:  # noqa: BLE001 — genuinely absent (upload never finished), not our bug
            missing.append(key)
    if missing:
        print(f"materialize {job.id}: {len(missing)} of "
              f"{len(job.extra_media_keys.split(','))} added photo(s) never uploaded — "
              f"continuing with the rest: {', '.join(missing[:5])}"
              + (", …" if len(missing) > 5 else ""), flush=True)
    return chat_txt, media_dir, missing


# Each task receives ARQ's ctx as the first arg.
async def _drop_missing_media(job_id: str, missing: list[str]) -> None:
    """A photo the client said it uploaded, but never actually did, must not keep costing every
    future re-ingest a failed download attempt — and must not go on being counted as "yours" on
    the grid. Same DB row `_materialize_export` read `extra_media_keys` from."""
    async with SessionLocal() as db:
        job = await db.get(Job, job_id)
        if not job:
            return
        kept = [k for k in (job.extra_media_keys or "").split(",") if k and k not in missing]
        job.extra_media_keys = ",".join(kept)
        await db.commit()


async def ingest_job(ctx, job_id: str) -> None:
    """Pull + unzip the export so downstream stages can read it, advance to `ingested`."""
    try:
        _set_progress(job_id, 10, "Unpacking your export")
        # SHOTS_FIRST=1 stops here and hands the user the picker (design-canvas flow). Without it
        # the reel plans straight through, exactly as before — so this ships dark until the web
        # screens are ready, and flipping the flow is one env var, not a deploy of half a feature.
        if os.environ.get("SHOTS_FIRST") == "1":
            # DELIBERATELY still `uploaded`. In this flow `ingested` is what the web app reads as
            # "the picker has something to show", and prepare_shots is what makes that true — it
            # writes grid.json + thumbs. Announcing it here raced the upload: the client asked for
            # the grid ~3s in, R2 404'd, and the picker never appeared.
            # ONE PREPARE AT A TIME. The phone re-asks every 20s while the job is still `uploaded`,
            # and a 36-photo prepare takes ~21s — so it ran twice. The lock lapses on its own
            # (a crashed worker must not strand the job), well inside the phone's retry loop.
            if await ctx["redis"].set(f"tripreel:preparing:{job_id}", "1", nx=True, ex=150):
                await ctx["redis"].enqueue_job("prepare_shots", job_id)
            else:
                print(f"ingest: {job_id} already preparing — duplicate request ignored", flush=True)
        else:
            await _set_state(job_id, JobState.ingested)
            await ctx["redis"].enqueue_job("plan_story", job_id)
    except Exception as e:  # noqa: BLE001
        await _fail(job_id, str(e))


async def prepare_shots(ctx, job_id: str) -> None:
    """Ingest ONLY: thumbnails + a candidate grid, so the user can pick shots before any AI runs.

    This is the first half of the design canvas's flow (upload → shots → music → create). Measured
    at ~2s against ~90s for a full plan, because nothing here calls a model: the pre-selection comes
    from the group's own reply counts and the quality gates ingest applies anyway. An upload that
    gets abandoned at the picker now costs nothing.
    """
    try:
        _set_progress(job_id, 20, "Reading your trip")
        async with SessionLocal() as db:
            job = await db.get(Job, job_id)
            if not job:
                return
            # PREPARE NEVER OVERTAKES CREATE. Adding photos in the picker enqueues a prepare pass
            # (~10s); pressing "Create my reel" during it enqueues plan_story, and the two then ran
            # CONCURRENTLY on one job — prepare finishing second tried to set `ingested` on a job
            # already `planned`, which is an illegal transition, and the job was marked FAILED with
            # the real error overwritten by "illegal job transition failed -> planned". Worse, both
            # write timeline/grid/mediamap, so the artifacts could interleave. If the user has moved
            # on, this pass has nothing left to prepare.
            if job.state not in (JobState.uploaded, JobState.ingested):
                print(f"prepare_shots: {job_id} already {job.state} — the reel is being made, skipping", flush=True)
                return
            added = [Path(k).name for k in (job.extra_media_keys or "").split(",") if k]
            try:
                length_sec = int((json.loads(job.edits_json) if job.edits_json else {}).get("length_sec") or 30)
            except (ValueError, TypeError):
                length_sec = 30
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp)
            chat_txt, media_dir, missing = _materialize_export(job, work)
            if missing:
                await _drop_missing_media(job_id, missing)
            out = work / "plan"
            out.mkdir(parents=True, exist_ok=True)
            # FACES AT UPLOAD TIME. The ~11s face pass used to run on Create, where the user waits
            # for it; here it overlaps the thumbnails while they are still tapping photos, and
            # Create finds plans/<job>/people.json ready. The media goes up to R2 now too, so a
            # director reel that never runs plan_story still renders from a cold cache.
            people_json = out / "people.json"
            face_proc = _start_faces(media_dir, people_json)
            media_pool = ThreadPoolExecutor(max_workers=8)
            media_future = media_pool.submit(_parallel_upload, [
                (str(p), f"media/{job_id}/{p.name}", "application/octet-stream")
                for p in media_dir.iterdir() if p.is_file()
            ])
            argv = ["npx", "tsx", "src/cli/prepare.ts",
                    "--media-dir", str(media_dir), "--out", str(out), "--length-sec", str(length_sec)]
            if chat_txt and Path(chat_txt).exists():
                argv += ["--chat", str(chat_txt)]
            if added:
                argv += ["--added", ",".join(added)]
            _run_node(argv)
            if face_proc is not None:
                try:
                    face_proc.wait(timeout=120)
                except Exception:  # noqa: BLE001
                    face_proc.kill()
            try:
                media_future.result()
            finally:
                media_pool.shutdown()
            # Create may have landed WHILE we worked. plan_story is now writing these same
            # artifacts, so publishing ours would interleave a fresh mediamap with its editplan —
            # exactly the id mismatch this whole class of bug comes from. Drop the work instead.
            async with SessionLocal() as db:
                cur = await db.get(Job, job_id)
                if not cur or cur.state not in (JobState.uploaded, JobState.ingested):
                    print(f"prepare_shots: {job_id} moved on ({cur.state if cur else 'gone'}) "
                          f"mid-pass — discarding this prepare", flush=True)
                    return
            for name in ("timeline.json", "grid.json", "mediamap.json", "people.json"):
                f = out / name
                if f.exists():
                    storage.upload(str(f), f"plans/{job_id}/{name}", "application/json")
            for sub, prefix in (("thumbs", "thumbs"), ("previews", "previews")):
                d = out / sub
                if d.is_dir():
                    _parallel_upload([(str(t), f"{prefix}/{job_id}/{t.name}", "image/jpeg") for t in d.glob("*.jpg")])
        # Only now — every artifact the picker reads is in R2, so `ingested` can't be observed
        # before the grid exists. Conditional, because a job that has moved past the picker must
        # never be dragged back to it (that raised IllegalTransition and failed the reel).
        async with SessionLocal() as db:
            cur = await db.get(Job, job_id)
            if cur and cur.state == JobState.uploaded:
                cur.state = transition(cur.state, JobState.ingested)
                await db.commit()
        _set_progress(job_id, 100, "Ready to pick your shots")
        print(f"prepare_shots: {job_id} ready for the picker", flush=True)
    except Exception as e:  # noqa: BLE001
        await _fail(job_id, str(e))


async def merge_added_media(ctx, job_id: str) -> None:
    """User added camera-roll photos: re-plan so they EXIF-merge into the timeline.

    A DIRECTOR reel whose added photos are all already in the timeline (or that has none — the
    user staged one and un-added it, which still routes the re-roll through /merge) goes straight
    to the cut: the re-plan was a 19s face pass + thumbnails for nothing (measured 2026-10-31)."""
    try:
        async with SessionLocal() as db:
            job = await db.get(Job, job_id)
            director = bool(job) and _is_director(job.edits_json)
            added = [Path(k).name for k in filter(None, ((job.extra_media_keys if job else None) or "").split(","))]
        if director and not _needs_merge(job_id, added):
            print(f"merge {job_id}: nothing new to fold in — straight to the cut", flush=True)
            await ctx["redis"].enqueue_job("select_job", job_id)
            return
        await ctx["redis"].enqueue_job("plan_story", job_id)
    except Exception as e:  # noqa: BLE001
        await _fail(job_id, str(e))


def _needs_merge(job_id: str, added: list[str]) -> bool:
    """Is any added photo missing from the current timeline? (No timeline yet → yes.)"""
    if not added:
        return False
    try:
        with tempfile.TemporaryDirectory() as t:
            p = Path(t) / "timeline.json"
            storage.download(f"plans/{job_id}/timeline.json", str(p))
            have = {m.get("file") for m in json.loads(p.read_text()).get("media", [])}
        return any(f not in have for f in added)
    except Exception:  # noqa: BLE001
        return True


def _fold_new_media(ej: dict, remap: dict[str, str], new_ids: list[str]) -> dict:
    """Rewrite a saved selection onto re-planned media ids, and — on a director reel — append the
    photos that did not exist before (the merge's additions) to the play order, so they join the
    reel at the end instead of vanishing: director mode plays ONLY what `order` names."""
    for k in ("exclude", "pin", "order", "highlights"):
        if isinstance(ej.get(k), list):
            ej[k] = [remap.get(i, i) for i in ej[k]]
    if isinstance(ej.get("captions"), dict):
        ej["captions"] = {remap.get(i, i): v for i, v in ej["captions"].items()}
    if isinstance(ej.get("zoom_focus"), dict):
        ej["zoom_focus"] = {remap.get(i, i): v for i, v in ej["zoom_focus"].items()}
    if ej.get("feature"):
        ej["feature"] = remap.get(ej["feature"], ej["feature"])
    if ej.get("mode") == "director" and new_ids:
        for k in ("order", "pin"):
            cur = list(ej.get(k) or [])
            ej[k] = cur + [i for i in new_ids if i not in cur and i not in (ej.get("exclude") or [])]
    return ej


def _start_faces(media_dir: Path, out: Path) -> "subprocess.Popen | None":
    """Face detection in the background: InsightFace (RetinaFace+ArcFace) via the audio venv when
    FACE_INSIGHTFACE=1 — ~2x the faces of YuNet on big group shots — else the YuNet script. The
    result (crop focus + face span per photo) is what keeps heads in the 9:16 frame and pans across
    a wide group; it is NOT the story, so director mode needs it just as much."""
    try:
        venv_py = _engine_dir() / ".venv-audio" / "bin" / "python"
        insf = _engine_dir() / "scripts" / "face_people_insf.py"
        if os.environ.get("FACE_INSIGHTFACE") == "1" and venv_py.exists() and insf.exists():
            cmd = [str(venv_py), "scripts/face_people_insf.py", str(media_dir), str(out)]
        else:
            cmd = ["python3", "scripts/face_people.py", str(media_dir), str(out)]
        return subprocess.Popen(cmd, cwd=str(_engine_dir()), env=dict(os.environ))
    except Exception:  # noqa: BLE001 — framing is best-effort
        return None


def _faces_cover(people_json: Path, media_dir: Path) -> bool:
    """Does an earlier face pass cover every photo now in the set? (Photos added later need a re-run.)"""
    try:
        seen = set(json.loads(people_json.read_text()).get("files") or [])
        want = {p.name for p in media_dir.iterdir() if p.is_file() and p.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif"}}
        return bool(seen) and want <= seen
    except Exception:  # noqa: BLE001
        return False


def _is_director(edits_json: str | None) -> bool:
    """Director mode: the user ordered the shots themselves (edits.mode == "director"). The plan
    then runs with no model and select.ts keeps their order as the reel (story/director.ts)."""
    try:
        return bool(edits_json) and json.loads(edits_json).get("mode") == "director"
    except ValueError:
        return False


async def analyze_music(ctx, job_id: str, filename: str) -> None:
    """The user's own song, analysed the moment it lands in the wizard — while they are still
    picking photos — and cached by content hash (_analyze_beatmap), so Create and every re-roll
    find the beat grid ready instead of paying ~22s for it each time."""
    import shutil
    try:
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "song"
            storage.download(f"extra/{job_id}/music/{filename}", str(src))
            mp3 = _engine_dir() / "assets" / "private" / "music" / f"custom-{job_id}.mp3"
            mp3.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(src, mp3)
            ok = _analyze_beatmap(mp3, _engine_dir() / "assets" / "beatmaps" / f"custom-{job_id}.json")
            print(f"analyze_music: {job_id} {filename} → {'beat grid cached' if ok else 'analysis failed (default grid)'}", flush=True)
    except Exception as e:  # noqa: BLE001 — best-effort warm-up; select_job analyses on demand anyway
        print(f"analyze_music: {job_id} skipped ({e})", flush=True)


async def select_job(ctx, job_id: str) -> None:
    """Advanced selection (Pro): re-flow the cut from the user's saved edits (no LLM call)
    via the Node select CLI, re-upload the plan artifacts, and re-render the preview."""
    try:
        _set_progress(job_id, 85, "Putting your shots on the beat")
        async with SessionLocal() as db:
            job = await db.get(Job, job_id)
            assert job
            if not job.edits_json:
                return
            with tempfile.TemporaryDirectory() as tmp:
                work = Path(tmp)
                director = _is_director(job.edits_json)
                # Pull the persisted curation + timeline so the re-flow + grid refresh work. A
                # director reel's FIRST cut arrives here straight from the picker (no plan_story),
                # so there is no curation yet — the user's order is the whole cut.
                try:
                    storage.download(f"plans/{job_id}/curation.json", str(work / "curation.json"))
                except Exception:  # noqa: BLE001
                    if not director:
                        raise
                    (work / "curation.json").write_text(json.dumps({"title": "", "template": "cinematic", "music": "", "moments": []}))
                try:   # crop focus + face span per photo, from the upload-time face pass
                    storage.download(f"plans/{job_id}/people.json", str(work / "people.json"))
                except Exception:  # noqa: BLE001
                    pass
                try:   # the reel as it stands: its track and its sign-off, both kept across a re-cut
                    storage.download(f"plans/{job_id}/editplan.json", str(work / "editplan.json"))
                except Exception:  # noqa: BLE001 — select.ts treats it as optional
                    pass
                try:   # the reel's decided captions — a re-flow re-applies them without Gemini
                    storage.download(f"plans/{job_id}/captions.json", str(work / "captions.json"))
                except Exception:  # noqa: BLE001
                    pass
                try:
                    storage.download(f"plans/{job_id}/timeline.json", str(work / "timeline.json"))
                except Exception:  # noqa: BLE001
                    pass  # grid refresh is best-effort
                (work / "edits.json").write_text(job.edits_json)
                # Re-cut at the chosen reel length + soundtrack vibe if the user changed them.
                length_args: list[str] = []
                try:
                    ej = json.loads(job.edits_json)
                    if ej.get("length_sec"):
                        length_args += ["--length-sec", str(int(ej["length_sec"]))]
                    if ej.get("vibe"):
                        length_args += ["--vibe", str(ej["vibe"])]
                    if ej.get("track_id"):
                        length_args += ["--track", str(ej["track_id"])]
                    # The group's closing sign-off. Passed even when blank, so clearing it sticks.
                    if ej.get("end_line") is not None:
                        length_args += ["--end-line", str(ej["end_line"])]
                    if ej.get("open_title"):
                        length_args += ["--open-title", str(ej["open_title"])]
                    # User-uploaded soundtrack: fetch + analyse it, score the reel to it.
                    if ej.get("vibe") == "upload" and ej.get("custom_music"):
                        import shutil as _sh
                        name = str(ej["custom_music"])
                        src = work / "upload_src"
                        storage.download(f"extra/{job_id}/music/{name}", str(src))
                        cust_mp3 = _engine_dir() / "assets" / "private" / "music" / f"custom-{job_id}.mp3"
                        cust_mp3.parent.mkdir(parents=True, exist_ok=True)
                        _sh.copyfile(src, cust_mp3)
                        # ALWAYS play the user's track. Add the precise beat-map only if the analysis
                        # venv is available; otherwise select.ts falls back to the default beat grid
                        # (track still plays) — never silently drop the chosen song.
                        length_args += ["--music-file", f"music/custom-{job_id}.mp3"]
                        cust_beat = _engine_dir() / "assets" / "beatmaps" / f"custom-{job_id}.json"
                        if _analyze_beatmap(cust_mp3, cust_beat):
                            length_args += ["--music-beatmap", str(cust_beat)]
                except Exception:  # noqa: BLE001
                    pass
                # CAPTIONS FOR A HAND-CURATED CUT. The planner's caption run judges the AI's cut;
                # a reel the user picked themselves was never asked "does anything in the chat
                # belong on THESE shots?" — so a 36-shot hand-picked reel played with one message,
                # the one thing that makes this product different. Point select.ts at the media so
                # it can run the same pass over whatever the user actually chose.
                # The pass needs the actual pictures. Take them from this box's cache when it's warm
                # and fall back to R2 when it isn't (a purged cache must not silently cost the reel
                # its captions). Bounded to the shots the user actually chose.
                media_dir = work / "media"
                media_dir.mkdir(parents=True, exist_ok=True)
                cap_args: list[str] = []
                try:
                    _tl = json.loads((work / "timeline.json").read_text()) if (work / "timeline.json").exists() else {}
                    if director and not _tl.get("messages"):
                        raise StopIteration("director cut with no messages — nothing to caption")
                    _file_of = {m["id"]: m.get("file") for m in _tl.get("media", [])}
                    _ej = json.loads(job.edits_json or "{}")
                    _want = [f for f in (_file_of.get(i) for i in (_ej.get("pin") or [])) if f]
                    if not _want:      # not a curated cut — judge the whole (small) trip instead
                        _want = [f for f in _file_of.values() if f][:60]
                    warm = _cache_dir(job_id) / "media"
                    for name in _want[:60]:
                        dst = media_dir / name
                        if dst.exists():
                            continue
                        src = warm / name
                        if src.exists():
                            try:
                                os.link(src, dst); continue
                            except OSError:
                                pass
                        try:
                            storage.download(f"media/{job_id}/{name}", str(dst))
                        except Exception:  # noqa: BLE001
                            try:
                                storage.download(f"extra/{job_id}/{name}", str(dst))   # an added photo
                            except Exception:  # noqa: BLE001
                                pass
                    if any(media_dir.iterdir()):
                        cap_args = ["--media-dir", str(media_dir)]
                except StopIteration:
                    pass
                except Exception as e:  # noqa: BLE001
                    print(f"caption media: skipped ({e})", flush=True)
                _run_node([
                    "npx", "tsx", "src/cli/select.ts",
                    "--dir", str(work), "--edits", str(work / "edits.json"),
                    "--cta", f"{get_settings().public_base_url}/clip/{job_id}",
                    *cap_args,
                    *length_args,
                    # Re-fit the music window to the re-rolled cut (keeps the hook/drop sync).
                    "--musicmap", str(_engine_dir() / "assets" / "beatmaps" / "default.json"),
                ])
                for name in ("editplan.json", "curation.json", "grid.json", "musicmap.json", "film.json", "render-meta.json", "captions.json"):
                    f = work / name
                    if f.exists():
                        storage.upload(str(f), f"plans/{job_id}/{name}", "application/json")
        await _set_state(job_id, JobState.planned)  # rework: previewed → planned
        await ctx["redis"].enqueue_job("render_preview", job_id)
    except Exception as e:  # noqa: BLE001
        await _fail(job_id, str(e))


async def restyle_closing(ctx, job_id: str) -> None:
    """Change ONLY the closing-card text. Patch the existing EditPlan's `closingLine` and re-render —
    no re-plan, no re-flow. The cut, music window, and every shot are untouched (the card is a fixed
    2 bars, so text can't shift the timeline), so this is just a re-render, not a reprocess."""
    try:
        async with SessionLocal() as db:
            job = await db.get(Job, job_id)
            assert job
            ej = json.loads(job.edits_json) if job.edits_json else {}
        end_line = str(ej.get("end_line") or "").strip()
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp)
            ep = work / "editplan.json"
            storage.download(f"plans/{job_id}/editplan.json", str(ep))
            plan = json.loads(ep.read_text())
            if end_line:
                plan["closingLine"] = end_line
            else:
                plan.pop("closingLine", None)
            ep.write_text(json.dumps(plan))
            storage.upload(str(ep), f"plans/{job_id}/editplan.json", "application/json")
            # The live browser preview plays film.json — refresh it to match the patched plan.
            try:
                storage.download(f"plans/{job_id}/musicmap.json", str(work / "musicmap.json"))
                storage.download(f"plans/{job_id}/render-meta.json", str(work / "render-meta.json"))
                _run_node(["npx", "tsx", "src/cli/compile-film.ts", "--dir", str(work)])
                for name in ("film.json", "render-meta.json"):
                    storage.upload(str(work / name), f"plans/{job_id}/{name}", "application/json")
            except Exception:  # noqa: BLE001 — live preview lags one edit; the render is still right
                pass
        await _set_state(job_id, JobState.planned)          # rework: previewed → planned
        await ctx["redis"].enqueue_job("render_preview", job_id)
    except Exception as e:  # noqa: BLE001
        await _fail(job_id, str(e))


async def plan_story(ctx, job_id: str) -> None:
    """ingest → StoryBrief → EditPlan via the Node plan CLI; upload the plan artifacts;
    advance to `planned`, then enqueue the watermarked preview."""
    try:
        async with SessionLocal() as db:
            job = await db.get(Job, job_id)
            assert job
            # If the user already refined this reel (length / soundtrack / selection), we must
            # re-apply those saved edits after re-planning — otherwise adding photos silently
            # reverts a 90s custom-track cut back to the 30s default.
            has_edits = bool(job.edits_json)
            _director = _is_director(job.edits_json)
            # MEDIA IDS ARE POSITIONAL (m0, m1, … in file order), so a re-plan with new photos
            # RENUMBERS them — and the user's saved selection then pointed at whichever photo now
            # holds that slot ("it didn't take my selection at all"). Remember id→filename from the
            # OLD timeline now; after the re-plan we map filename→new id and rewrite the edits.
            old_id_to_file: dict[str, str] = {}
            if has_edits:
                try:
                    with tempfile.TemporaryDirectory() as _t:
                        _p = Path(_t) / "timeline.json"
                        storage.download(f"plans/{job_id}/timeline.json", str(_p))
                        old_id_to_file = {
                            m["id"]: m["file"] for m in json.loads(_p.read_text()).get("media", [])
                        }
                except Exception:  # noqa: BLE001 — first plan, or no timeline yet
                    old_id_to_file = {}
            with tempfile.TemporaryDirectory() as tmp:
                work = Path(tmp)
                _set_progress(job_id, 20, "Reading your chat & photos")
                chat_txt, media_dir, missing = _materialize_export(job, work / "export")
                if missing:
                    await _drop_missing_media(job_id, missing)
                # A chat exported WITHOUT media (or an empty photo set) has nothing visual to build
                # a reel from — fail fast with a message the UI can show, not a raw plan.ts crash.
                _media_exts = {".jpg", ".jpeg", ".png", ".heic", ".heif", ".webp", ".gif", ".mp4", ".mov", ".m4v", ".3gp", ".avi", ".webm", ".mkv"}
                if not any(p.is_file() and p.suffix.lower() in _media_exts for p in media_dir.iterdir()):
                    raise RuntimeError("NO_MEDIA: This export has no photos or videos. In WhatsApp choose “Export chat → Include media”, or use 📸 Photos to add shots from your camera roll.")
                out = work / "plan"
                # Face coverage: detect + cluster people so the cut can include everyone. Run it
                # CONCURRENTLY with plan.ts — the slow Gemini brief inside plan.ts doesn't need
                # people.json (it's read later, for coverage), so the ~10s of face work overlaps
                # the ~50s brief instead of adding to it. plan.ts waits for the file if needed.
                # The MEDIA upload doesn't depend on the plan at all — start pushing it to R2 now, so
                # those hundreds of PUTs overlap the ~45s engine run instead of trailing it. Only the
                # thumbnails (which the engine produces) have to wait.
                media_pool = ThreadPoolExecutor(max_workers=8)
                media_future = media_pool.submit(_parallel_upload, [
                    (str(p), f"media/{job_id}/{p.name}", "application/octet-stream")
                    for p in media_dir.iterdir() if p.is_file()
                ])

                people_arg: list[str] = []
                face_proc = None
                pj = work / "people.json"
                # The upload-time pass (prepare_shots) usually has this already; re-run only when
                # photos were added since.
                try:
                    storage.download(f"plans/{job_id}/people.json", str(pj))
                    if not _faces_cover(pj, media_dir):
                        pj.unlink()
                except Exception:  # noqa: BLE001 — none yet
                    pass
                if pj.exists():
                    people_arg = ["--people", str(pj)]
                else:
                    _set_progress(job_id, 35, "Recognizing your friends")
                    face_proc = _start_faces(media_dir, pj)
                    if face_proc is not None:
                        people_arg = ["--people", str(pj)]
                _set_progress(job_id, 50, "Cutting to the beat")
                # Reel length: default short ~30s (punchy/social); "long" → a fuller ~75s keepsake.
                length_sec = "75" if str(getattr(job.length, "value", job.length)) == "long" else "30"
                # Carry the user's saved length + sign-off into a RE-plan (e.g. after adding photos),
                # so the re-plan doesn't hand back a default cut before select_job re-applies them.
                plan_extra: list[str] = []
                # Photos the user added themselves outrank AI picks when slots are scarce.
                _added = [Path(k).name for k in filter(None, (job.extra_media_keys or "").split(","))]
                if _added:
                    plan_extra += ["--added", ",".join(_added)]
                if job.edits_json:
                    try:
                        _ej = json.loads(job.edits_json)
                        if _ej.get("length_sec"):
                            length_sec = str(int(_ej["length_sec"]))
                        if _ej.get("end_line"):
                            plan_extra += ["--end-line", str(_ej["end_line"])]
                        if _ej.get("open_title"):
                            plan_extra += ["--open-title", str(_ej["open_title"])]
                        if _ej.get("track_id"):
                            plan_extra += ["--track", str(_ej["track_id"])]
                        # Where the user dropped each added photo (tap-to-place). Written to a file:
                        # a filename map is far too long for an argv string on a big trip.
                        if _ej.get("placements"):
                            _pl = out / "placements.json"
                            out.mkdir(parents=True, exist_ok=True)
                            _pl.write_text(json.dumps(_ej["placements"]))
                            plan_extra += ["--placements", str(_pl)]
                    except Exception:  # noqa: BLE001
                        pass
                # The captions this reel has already accepted. plan.ts reads it and never re-judges
                # those lines — without it a message the user watched and liked can be deleted by
                # the next run's story pass (measured drift: 6 kept, then 4).
                out.mkdir(parents=True, exist_ok=True)   # plan.ts creates it, but we write into it first
                try:
                    storage.download(f"plans/{job_id}/captions.json", str(out / "captions.json"))
                except Exception:  # noqa: BLE001
                    pass   # first plan for this reel — nothing accepted yet
                _run_node([
                    "npx", "tsx", "src/cli/plan.ts",
                    "--chat", str(chat_txt), "--media-dir", str(media_dir),
                    "--out", str(out), "--cta", f"{get_settings().public_base_url}/clip/{job_id}",
                    "--length-sec", length_sec,
                    *plan_extra,
                    *people_arg,
                    "--extract",  # real EXIF/blur/screenshot/dup + video voice-worth signals
                    # Music-structure fit: window the track to its hook/drop section + land the
                    # climax on the musical drop (Instagram-style "play the chorus").
                    "--musicmap", str(_engine_dir() / "assets" / "beatmaps" / "default.json"),
                ], no_gemini=_director)
                if face_proc is not None:
                    try:
                        face_proc.wait(timeout=5)  # should already be done (ran during the brief)
                    except Exception:  # noqa: BLE001
                        face_proc.kill()
                    if pj.exists():
                        storage.upload(str(pj), f"plans/{job_id}/people.json", "application/json")
                for name in ("editplan.json", "mediamap.json", "curation.json", "timeline.json", "grid.json", "musicmap.json", "film.json", "render-meta.json", "grammar.json", "captions.json"):
                    f = out / name
                    if f.exists():
                        storage.upload(str(f), f"plans/{job_id}/{name}", "application/json")
                # Thumbnails only — the media has been uploading in the background since before the
                # engine started. Wait for it here so the render always finds every file in R2.
                _set_progress(job_id, 80, "Polishing the cut")
                thumbs = out / "thumbs"
                if thumbs.is_dir():
                    _parallel_upload([(str(t), f"thumbs/{job_id}/{t.name}", "image/jpeg") for t in thumbs.glob("*.jpg")])
                # ~1280px variants the live in-browser player composites (phones can't chew 12MP).
                previews = out / "previews"
                if previews.is_dir():
                    _parallel_upload([(str(t), f"previews/{job_id}/{t.name}", "image/jpeg") for t in previews.glob("*.jpg")])
                media_future.result()
                media_pool.shutdown()
        await _set_state(job_id, JobState.planned)
        # Re-apply the user's saved length/soundtrack/selection on top of the fresh plan; first-time
        # plans (no edits yet) go straight to preview.
        # Re-map the saved selection onto the NEW ids before select_job re-applies it.
        if has_edits and old_id_to_file:
            try:
                with tempfile.TemporaryDirectory() as _t:
                    _p = Path(_t) / "timeline.json"
                    storage.download(f"plans/{job_id}/timeline.json", str(_p))
                    file_to_new = {m["file"]: m["id"] for m in json.loads(_p.read_text()).get("media", [])}
                remap = {old: file_to_new[f] for old, f in old_id_to_file.items() if f in file_to_new}
                old_files = set(old_id_to_file.values())
                new_ids = [i for f, i in file_to_new.items() if f not in old_files]
                async with SessionLocal() as db:
                    j2 = await db.get(Job, job_id)
                    ej = _fold_new_media(json.loads(j2.edits_json or "{}"), remap, new_ids)
                    j2.edits_json = json.dumps(ej)
                    await db.commit()
                print(f"plan {job_id}: re-mapped selection onto {len(remap)} new media ids"
                      + (f", {len(new_ids)} added photo(s) appended to the order" if new_ids and ej.get("mode") == "director" else ""), flush=True)
            except Exception as e:  # noqa: BLE001 — a failed remap must not lose the reel
                print(f"plan {job_id}: selection remap skipped ({e})", flush=True)
        await ctx["redis"].enqueue_job("select_job" if has_edits else "render_preview", job_id)
    except Exception as e:  # noqa: BLE001
        await _fail(job_id, str(e))


def _render(job_id: str, *, hd: bool) -> str:
    """Download the plan + media + beat map, render via the Node CLI, upload the mp4."""
    out_key = f"renders/{job_id}/{'hd' if hd else 'preview'}.mp4"
    # Stage on the SAME filesystem as the media cache. The default temp dir is /tmp, which on this
    # box is tmpfs (RAM) — so os.link() below always failed with EXDEV and silently fell back to
    # copyfile, pulling the whole trip (135MB+) off disk into RAM on every single render. Same-fs
    # staging makes the hardlink actually work: zero bytes copied, zero RAM held.
    scratch = Path(get_settings().media_cache_dir) / "_render"
    scratch.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=str(scratch)) as tmp:
        work = Path(tmp)
        pub = work / "public"
        (pub / "media").mkdir(parents=True)
        storage.download(f"plans/{job_id}/editplan.json", str(work / "editplan.json"))
        storage.download(f"plans/{job_id}/mediamap.json", str(work / "mediamap.json"))
        # Stage this job's media into the render's public dir (paths in mediamap are
        # publicDir-relative, e.g. "media/IMG-0001.jpg"). The plan stage already unpacked every file
        # onto this box's SSD, so HARDLINK from that cache — no bytes move, no network. Only files
        # the cache is missing (purged, or a render on a fresh box) are pulled from R2.
        import os
        import shutil
        mm = json.loads((work / "mediamap.json").read_text())
        cache_media = _cache_dir(job_id) / "media"
        misses: list[tuple[str, str]] = []
        for rel in mm.values():
            name = Path(rel).name
            dst, src = pub / "media" / name, cache_media / name
            if src.exists():
                try:
                    os.link(src, dst)          # same filesystem → instant, zero bytes copied
                    continue
                except OSError:
                    try:
                        shutil.copyfile(src, dst)   # cross-device → still local, still no network
                        continue
                    except OSError:
                        pass                        # fall through to R2
            misses.append((f"media/{job_id}/{name}", str(dst)))
        print(f"render {job_id}: {len(mm) - len(misses)}/{len(mm)} media from local cache, {len(misses)} from R2", flush=True)
        _parallel_download(misses)
        # Stage the bundled render assets the composition references via staticFile():
        # the font (fonts/Heebo.ttf) and the chosen music track (editplan.music, e.g.
        # "music/track.mp3"). These ship with the engine, not per-job.
        import shutil as _sh
        assets = _engine_dir() / "assets" / "private"
        font = assets / "fonts" / "Heebo.ttf"
        if font.exists():
            (pub / "fonts").mkdir(parents=True, exist_ok=True)
            _sh.copyfile(font, pub / "fonts" / "Heebo.ttf")
        music_rel = json.loads((work / "editplan.json").read_text()).get("music")
        if music_rel and (assets / music_rel).exists():
            (pub / Path(music_rel).parent).mkdir(parents=True, exist_ok=True)
            _sh.copyfile(assets / music_rel, pub / music_rel)
        # Prefer the windowed music map + start offset from the plan stage (so the reel rides
        # the song's hook/drop). Fall back to the full-track beat map if the plan didn't emit one.
        music_args = ["--beatmap", str(_engine_dir() / "assets" / "beatmaps" / "default.json")]
        try:
            storage.download(f"plans/{job_id}/musicmap.json", str(work / "musicmap.json"))
            music_start = 0.0
            try:
                storage.download(f"plans/{job_id}/render-meta.json", str(work / "render-meta.json"))
                music_start = json.loads((work / "render-meta.json").read_text()).get("musicStartSec", 0)
            except Exception:  # noqa: BLE001
                pass
            music_args = ["--musicmap", str(work / "musicmap.json"), "--music-start", str(music_start)]
        except Exception:  # noqa: BLE001 — no window emitted; use the static beatmap
            pass
        out_mp4 = work / "out.mp4"
        # The render is the longest single step (~1s per second of reel). Report it as it goes —
        # a bar parked on "Rendering your reel" for a minute is what users called "stuck".
        def _report(frac: float) -> None:
            if hd:
                _set_progress(job_id, 95 + int(4 * frac), f"Making your HD file · {int(frac * 100)}%")
            else:
                _set_progress(job_id, 90 + int(9 * frac), f"Rendering your reel · {int(frac * 100)}%")
        _run_node([
            "node", "scripts/render-film.mjs",
            "--editplan", str(work / "editplan.json"),
            *music_args,
            "--mediamap", str(work / "mediamap.json"),
            "--out", str(out_mp4), "--mode", "hd" if hd else "preview",
            "--public-dir", str(pub),
        ], progress=(work / "render-progress", _report))
        storage.upload(str(out_mp4), out_key, "video/mp4")
        if not hd:
            _last_cut[job_id] = {"duration_sec": _probe_duration(out_mp4), "music_title": _music_title(job_id, music_rel)}
    return out_key


def _upload_title(edits_json: str | None) -> str | None:
    """'upload-Amadou___Mariam_-_Filaou_Bessame.mp3' → 'Amadou Mariam - Filaou Bessame'."""
    try:
        name = (json.loads(edits_json or "{}") or {}).get("custom_music") or ""
    except (ValueError, TypeError):
        return None
    stem = Path(name).stem.removeprefix("upload-")
    title = " ".join(stem.replace("_", " ").split())
    import re as _re   # YouTube-rip noise, not part of the song's name
    title = _re.sub(r"\s*\b(official\s+(music\s+)?(video|audio)|lyrics?\s+video|lyrics|hd|4k)\b\s*$", "", title, flags=_re.I).strip(" -")
    return title[:60] or None


# What the preview render just produced, handed from _render to render_preview (which owns the DB write).
_last_cut: dict[str, dict] = {}


def _probe_duration(mp4: Path) -> float | None:
    try:
        out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(mp4)],
                             capture_output=True, text=True, timeout=30).stdout.strip()
        return round(float(out), 1) if out else None
    except Exception:  # noqa: BLE001 — a missing duration only costs the library its badge
        return None


def _music_title(job_id: str, music_rel: str | None) -> str | None:
    """A human name for the reel's song: the catalog title, or the user's own upload's filename."""
    if not music_rel:
        return None
    name = Path(music_rel).name
    if name.startswith("custom-"):
        return "Your song"      # render_preview names it from the upload (_upload_title)
    try:
        cat = json.loads((_engine_dir() / "assets" / "tracks" / "catalog.json").read_text())
        for t in (cat.get("tracks", []) if isinstance(cat, dict) else cat):
            if t.get("file") == name:
                return t.get("title")
    except Exception:  # noqa: BLE001
        pass
    return None


async def render_preview(ctx, job_id: str) -> None:
    """Low-res ~60s cut (free tier) → `previewed`. If this reel was ALREADY paid for, the new cut
    also has to become a new HD file — we promise "editing re-renders your HD (free)" — so it
    walks straight on to `paid` → render_hd without another payment. `hd_key` is the durable proof
    of purchase; the state itself can't be, since re-editing takes it back through `planned`."""
    try:
        _set_progress(job_id, 90, "Rendering your reel")
        key = _render(job_id, hd=False)
        cut = _last_cut.pop(job_id, {})
        await _set_state(job_id, JobState.previewed, preview_key=key)
        # Every finished cut refreshes the library entry: listed by when it was last edited, with
        # its REAL length and song. An own upload is named from the file the user chose.
        async with SessionLocal() as db:
            j = await db.get(Job, job_id)
            if j:
                title = cut.get("music_title")
                if title == "Your song":
                    title = _upload_title(j.edits_json) or title
                j.edited_at = datetime.now(timezone.utc)
                j.duration_sec = cut.get("duration_sec")
                j.music_title = title
                await db.commit()
        async with SessionLocal() as db:
            job = await db.get(Job, job_id)
            already_paid = bool(job and job.hd_key)
        if already_paid:
            _set_progress(job_id, 95, "Re-rendering your HD")
            await _set_state(job_id, JobState.paid)
            await ctx["redis"].enqueue_job("render_hd", job_id)
    except Exception as e:  # noqa: BLE001
        await _fail(job_id, str(e))


def _plan_fingerprint(job_id: str) -> str | None:
    """Hash of everything an HD render is made from. A pre-rendered HD file is only reused when the
    reel hasn't been re-cut since (a re-roll rewrites these plan files, so the hash moves)."""
    import hashlib
    h = hashlib.sha256()
    try:
        with tempfile.TemporaryDirectory() as t:
            for name in ("editplan.json", "mediamap.json", "musicmap.json", "render-meta.json"):
                f = Path(t) / name
                try:
                    storage.download(f"plans/{job_id}/{name}", str(f))
                    h.update(name.encode()); h.update(f.read_bytes())
                except Exception:  # noqa: BLE001 — an optional file simply isn't part of the plan
                    h.update(f"{name}:-".encode())
    except Exception:  # noqa: BLE001
        return None
    return h.hexdigest()


def _prerender_marker(job_id: str) -> Path:
    return Path(get_settings().media_cache_dir) / "_render" / f"prerender-{job_id}"


async def prerender_hd(ctx, job_id: str) -> None:
    """START THE HD FILE WHEN CHECKOUT OPENS, not when the payment lands. Paying on Gumroad takes a
    couple of minutes, and the HD render used to start only after that — another two minutes of
    "making your HD" on top. Rendered speculatively into the real HD key with a stamp of the plan
    it was made from; render_hd reuses it if the reel hasn't changed. State is never touched here:
    nothing is unlocked until the webhook says so (the presigned download only exists once paid)."""
    import asyncio
    marker = _prerender_marker(job_id)
    try:
        async with SessionLocal() as db:
            job = await db.get(Job, job_id)
            if not job or job.state != JobState.previewed or job.hd_key:
                return
        fp = _plan_fingerprint(job_id)
        if not fp:
            return
        try:
            with tempfile.TemporaryDirectory() as t:
                st = Path(t) / "stamp"
                storage.download(f"renders/{job_id}/hd.stamp", str(st))
                if st.read_text().strip() == fp:
                    return          # already pre-rendered for exactly this cut
        except Exception:  # noqa: BLE001 — no stamp yet
            pass
        marker.parent.mkdir(parents=True, exist_ok=True)
        marker.write_text(fp)
        await asyncio.to_thread(_render, job_id, hd=True)
        with tempfile.TemporaryDirectory() as t:
            st = Path(t) / "stamp"
            st.write_text(fp)
            storage.upload(str(st), f"renders/{job_id}/hd.stamp", "text/plain")
        print(f"prerender_hd {job_id}: ready", flush=True)
    except Exception as e:  # noqa: BLE001 — speculative: a failure just means render_hd does the work
        print(f"prerender_hd {job_id}: skipped ({e})", flush=True)
    finally:
        marker.unlink(missing_ok=True)


async def render_hd(ctx, job_id: str) -> None:
    """Full-res, no-watermark render after unlock → `rendered` + create the Clip."""
    import asyncio
    import time
    try:
        # A pre-render still running for this reel? Wait for it rather than render twice.
        marker = _prerender_marker(job_id)
        t0 = time.time()
        while marker.exists() and time.time() - t0 < 600:
            await asyncio.sleep(2)
        key = None
        fp = _plan_fingerprint(job_id)
        try:
            with tempfile.TemporaryDirectory() as t:
                st = Path(t) / "stamp"
                storage.download(f"renders/{job_id}/hd.stamp", str(st))
                if fp and st.read_text().strip() == fp and storage.exists(f"renders/{job_id}/hd.mp4"):
                    key = f"renders/{job_id}/hd.mp4"
                    print(f"render_hd {job_id}: reusing the pre-rendered HD (plan unchanged)", flush=True)
        except Exception:  # noqa: BLE001 — no pre-render
            pass
        if key is None:
            key = _render(job_id, hd=True)
        await _set_state(job_id, JobState.rendered, hd_key=key)
        async with SessionLocal() as db:
            db.add(Clip(job_id=job_id, title="My Trip"))
            await db.commit()
    except Exception as e:  # noqa: BLE001
        await _fail(job_id, str(e))


def _purge_media_cache() -> int:
    """Drop local cache dirs older than MEDIA_CACHE_HOURS. Safe by construction: every reader falls
    back to R2 on a miss, so the worst case of purging too eagerly is a slower render."""
    import shutil as _sh
    import time
    root = Path(get_settings().media_cache_dir)
    if not root.is_dir():
        return 0
    cutoff = time.time() - get_settings().media_cache_hours * 3600
    freed = 0
    for d in root.iterdir():
        try:
            if d.name == "_render":
                continue   # render scratch, not a job's media — tempfile owns its own cleanup
            if d.is_dir() and d.stat().st_mtime < cutoff:
                _sh.rmtree(d, ignore_errors=True)
                freed += 1
        except OSError:
            pass
    return freed


async def place_added_media(ctx, job_id: str) -> None:
    """Decide where freshly-uploaded photos belong — right after the upload, not at the next re-cut.

    A camera-roll photo carries no EXIF, so without this it sits at the end of the trip and the
    user is left guessing where it will land ("the repositioning is very hard after upload"). The
    answer is stored as `placements` on the job's edits, which the planner already honours and the
    user can still override by hand. Never touches state, never fails a job: no answer just means
    the old trip-end behaviour.
    """
    try:
        async with SessionLocal() as db:
            job = await db.get(Job, job_id)
            if not job or not job.extra_media_keys:
                return
            staged = [k for k in job.extra_media_keys.split(",") if k]
            try:
                edits = json.loads(job.edits_json) if job.edits_json else {}
            except ValueError:
                edits = {}
            placements: dict = dict(edits.get("placements") or {})
        todo = [Path(k).name for k in staged if Path(k).name not in placements]
        if not todo:
            return
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp)
            media = work / "media"
            media.mkdir(parents=True, exist_ok=True)
            tl = work / "timeline.json"
            try:
                storage.download(f"plans/{job_id}/timeline.json", str(tl))
            except Exception:  # noqa: BLE001
                return          # no trip to place against yet (first plan hasn't run)
            # The added files, plus the trip photos the sampler may ask to look at.
            for k in staged:
                if Path(k).name in todo:
                    storage.download(k, str(media / Path(k).name))
            # In PARALLEL. Serially this was ~73s on a 180-photo trip — long enough that the editor
            # stopped waiting and the user saw their photos still sitting at the front, concluding
            # (reasonably) that placement had failed. The work is pure network, so fan it out.
            def _pull(f: str) -> None:
                try:
                    storage.download(f"media/{job_id}/{f}", str(media / f))
                except Exception:  # noqa: BLE001
                    pass        # a purged source just isn't a candidate
            _files = [m.get("file") for m in json.loads(tl.read_text()).get("media", [])]
            _files = [f for f in _files if f and not (media / f).exists()]
            with ThreadPoolExecutor(max_workers=24) as _pool:
                list(_pool.map(_pull, _files))
            out = _run_node([
                "npx", "tsx", "src/cli/place.ts",
                "--media-dir", str(media), "--timeline", str(tl), "--added", ",".join(todo),
            ], capture=True)
        guess = json.loads(out or "{}")
        if not guess:
            return
        async with SessionLocal() as db:
            job = await db.get(Job, job_id)
            if not job:
                return
            try:
                edits = json.loads(job.edits_json) if job.edits_json else {}
            except ValueError:
                edits = {}
            # The user's own choice always wins — only fill the gaps.
            merged = {**guess, **(edits.get("placements") or {})}
            edits["placements"] = merged
            job.edits_json = json.dumps(edits)
            await db.commit()
        print(f"placement: {len(guess)}/{len(todo)} newly-added photo(s) placed at upload time", flush=True)
    except Exception as e:  # noqa: BLE001
        print(f"placement: skipped ({e})", flush=True)


async def purge_sources(ctx) -> None:
    """Retention cron — delete source media past MEDIA_RETENTION_DAYS, and sweep the local cache."""
    from ..services.retention import purge_expired_sources
    freed = _purge_media_cache()
    if freed:
        print(f"media cache: purged {freed} job dirs")
    async with SessionLocal() as db:
        await purge_expired_sources(db)
