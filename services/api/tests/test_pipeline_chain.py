"""End-to-end integration of the worker pipeline WITHOUT Docker/Redis/S3.

Drives the real task chain — ingest_job → plan_story → render_preview — against a local
filesystem "S3", a SQLite DB, and a fake queue, on a real exported chat .zip. The plan
stage runs the actual Node CLI (ingest → StoryBrief → Story Engine); only the GPU render
subprocess is stubbed (it's proven separately). Asserts the state machine advances and the
artifacts (EditPlan, media, preview) flow through storage as designed."""
from __future__ import annotations
import shutil
import zipfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]  # env (DATABASE_URL, RENDER_ENGINE_DIR) is set in conftest.py

import pytest  # noqa: E402
from app.db import engine, SessionLocal  # noqa: E402
from app.models import Base, Job  # noqa: E402
from app.state import JobState  # noqa: E402
from app.queue import tasks  # noqa: E402
from app.services import storage  # noqa: E402

ASSETS = REPO / "assets" / "private"
pytestmark = pytest.mark.skipif(
    not (ASSETS / "chat.txt").exists(), reason="private Paros assets not present"
)


class FakeRedis:
    def __init__(self):
        self.jobs = []

    async def enqueue_job(self, name, *args):
        self.jobs.append((name, args))


@pytest.fixture()
def bucket(tmp_path, monkeypatch):
    """Local-filesystem stand-in for S3, wired into app.services.storage."""
    root = tmp_path / "bucket"

    def up(src, key, content_type="application/octet-stream"):
        dst = root / key
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(src, dst)
        return key

    def down(key, dest):
        shutil.copy(root / key, dest)

    monkeypatch.setattr(storage, "upload", up)
    monkeypatch.setattr(storage, "download", down)

    # …and a THROWAWAY media cache. The worker keeps every job's unpacked export on local disk
    # keyed by job id, and this test always uses "j1" — so a run inherited the media unpacked by
    # whichever run came first and quietly ignored its own fixture. (That is exactly how this test
    # ended up planning a 1-shot film from a zip that holds twelve photos.)
    monkeypatch.setattr(tasks, "_cache_dir", lambda job_id: tmp_path / "cache" / job_id)
    return root


async def _reset_db():
    # Belt and braces with conftest: never drop tables anywhere but the suite's own SQLite file.
    assert str(engine.url).startswith("sqlite"), f"refusing to reset a non-test database: {engine.url}"
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)


def _make_zip(path: Path) -> None:
    """A small but real WhatsApp-style export: the chat + a handful of media."""
    # MID-TRIP media, not the first 8 by name: the chat opens with planning screenshots, and the
    # ingest gate drops those — the chain then planned a 1-shot film and this test indexed past
    # the end of `moments` for reasons that had nothing to do with the pipeline.
    media = sorted((ASSETS / "media").glob("*"))[100:112]
    with zipfile.ZipFile(path, "w") as z:
        z.write(ASSETS / "chat.txt", "chat.txt")
        for m in media:
            z.write(m, m.name)


async def test_full_pipeline_chain(tmp_path, bucket, monkeypatch):
    await _reset_db()

    # 1) "Upload": create the job + put the export .zip in storage.
    zip_path = tmp_path / "export.zip"
    _make_zip(zip_path)
    async with SessionLocal() as db:
        job = Job(state=JobState.uploaded, source_key="sources/j1/chat.zip")
        job.id = "j1"
        db.add(job)
        await db.commit()
    storage.upload(str(zip_path), "sources/j1/chat.zip")

    ctx = {"redis": FakeRedis()}

    # 2) Ingest → ingested, and it chains to plan_story.
    await tasks.ingest_job(ctx, "j1")
    async with SessionLocal() as db:
        assert (await db.get(Job, "j1")).state == JobState.ingested
    assert ("plan_story", ("j1",)) in ctx["redis"].jobs

    # 3) Plan (REAL Node CLI: ingest → StoryBrief → Story Engine) → planned.
    await tasks.plan_story(ctx, "j1")
    async with SessionLocal() as db:
        job = await db.get(Job, "j1")
        assert job.state == JobState.planned, f"plan failed: {job.error}"
    # The EditPlan + media actually landed in storage.
    ep = bucket / "plans" / "j1" / "editplan.json"
    assert ep.exists()
    import json
    plan = json.loads(ep.read_text())
    assert len(plan["moments"]) > 0
    assert (bucket / "plans" / "j1" / "mediamap.json").exists()
    assert (bucket / "plans" / "j1" / "grid.json").exists()
    assert list((bucket / "thumbs" / "j1").glob("*.jpg")), "grid thumbnails not generated"
    assert list((bucket / "media" / "j1").glob("*")), "media not persisted for render"
    assert ("render_preview", ("j1",)) in ctx["redis"].jobs

    # 4) Render preview — stub the GPU subprocess (proven separately); assert it produces a
    #    file via the real storage/public-dir flow and reaches `previewed`.
    real_run = tasks._run_node

    def stub_render(argv, **_kw):   # _kw: the render progress hook
        # Stub only the GPU render; run the real select.ts (re-flow) CLI.
        if any("render-film" in a for a in argv):
            out = argv[argv.index("--out") + 1]
            Path(out).write_bytes(b"\x00fake-mp4")
            assert "--public-dir" in argv  # worker must provide the media dir
            return
        real_run(argv)

    monkeypatch.setattr(tasks, "_run_node", stub_render)
    await tasks.render_preview(ctx, "j1")
    async with SessionLocal() as db:
        job = await db.get(Job, "j1")
        assert job.state == JobState.previewed
        assert job.preview_key == "renders/j1/preview.mp4"
    assert (bucket / "renders" / "j1" / "preview.mp4").exists()

    # 5) Advanced selection (Pro): exclude a shot → re-flow (REAL select CLI) → re-render.
    import json as _json
    plan = _json.loads((bucket / "plans" / "j1" / "editplan.json").read_text())
    victim = plan["moments"][1]["mediaId"]
    async with SessionLocal() as db:
        job = await db.get(Job, "j1")
        job.edits_json = _json.dumps({"exclude": [victim]})
        await db.commit()
    await tasks.select_job(ctx, "j1")
    async with SessionLocal() as db:
        assert (await db.get(Job, "j1")).state == JobState.planned  # rework: previewed → planned
    reflowed = _json.loads((bucket / "plans" / "j1" / "editplan.json").read_text())
    assert victim not in [m["mediaId"] for m in reflowed["moments"]]  # the edit took effect
    assert (bucket / "plans" / "j1" / "grid.json").exists()
    # …and it re-renders the preview back to `previewed`.
    await tasks.render_preview(ctx, "j1")
    async with SessionLocal() as db:
        assert (await db.get(Job, "j1")).state == JobState.previewed
