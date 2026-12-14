"""ARQ worker settings: registers the pipeline tasks + the retention cron."""
from __future__ import annotations
from arq.connections import RedisSettings
from arq import cron
from ..config import get_settings
from . import tasks


class WorkerSettings:
    redis_settings = RedisSettings.from_dsn(get_settings().redis_url)
    # Big trips (hundreds of media + Gemini + render) can take minutes; the 300s default kills
    # them mid-flight. Allow up to 20 min per task.
    job_timeout = 1200
    functions = [
        tasks.ingest_job,
        tasks.prepare_shots,
        tasks.merge_added_media,
        tasks.select_job,
        tasks.restyle_closing,
        tasks.plan_story,
        tasks.prerender_hd,
        tasks.render_preview,
        tasks.render_hd,
        tasks.place_added_media,
        tasks.analyze_music,
    ]
    cron_jobs = [cron(tasks.purge_sources, hour=3, minute=0)]  # nightly retention sweep
