"""Render seam: the worker shells out to the Node/Remotion engine (repo root) to turn an
EditPlan JSON + assets into an MP4. The actual Remotion invocation lives in the Node repo;
this builds the argv and runs it. `dry_run` lets tests exercise the wiring without spawning."""
from __future__ import annotations
import json
import subprocess
from pathlib import Path
from ..config import get_settings


def build_argv(edit_plan_path: str, beatmap_path: str, mediamap_path: str, out_path: str, hd: bool) -> list[str]:
    """The command the worker runs. Mirrors the Node render CLI (scripts/render-film.mjs):
    preview = low-res + watermark; hd = full-res, no watermark."""
    engine = get_settings().render_engine_dir
    return [
        "node", str(Path(engine) / "scripts" / "render-film.mjs"),
        "--editplan", edit_plan_path,
        "--beatmap", beatmap_path,
        "--mediamap", mediamap_path,
        "--out", out_path,
        "--mode", "hd" if hd else "preview",
    ]


def render(edit_plan: dict, beatmap: dict, mediamap: dict, out_path: str, *, hd: bool,
           workdir: str, dry_run: bool = False) -> str:
    """Write the JSON inputs, invoke the engine, return the output mp4 path."""
    wd = Path(workdir)
    wd.mkdir(parents=True, exist_ok=True)
    ep = wd / "editplan.json"; ep.write_text(json.dumps(edit_plan))
    bm = wd / "beatmap.json"; bm.write_text(json.dumps(beatmap))
    mm = wd / "mediamap.json"; mm.write_text(json.dumps(mediamap))
    argv = build_argv(str(ep), str(bm), str(mm), out_path, hd)
    if dry_run:
        return out_path
    subprocess.run(argv, check=True, cwd=get_settings().render_engine_dir)
    return out_path
