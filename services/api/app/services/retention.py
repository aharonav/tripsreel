"""Privacy: delete uploaded SOURCE media after MEDIA_RETENTION_DAYS (design §7 non-
functional). Renders are kept; only the user's raw .zip + extra photos are purged. Run as
an ARQ cron. Pure selection logic (`expired_source_jobs`) is unit-testable."""
from __future__ import annotations
from datetime import datetime, timedelta, timezone
from sqlalchemy import select
from ..models import Job
from ..config import get_settings
from . import storage


def cutoff(now: datetime, days: int) -> datetime:
    return now - timedelta(days=days)


async def purge_expired_sources(session) -> int:
    s = get_settings()
    edge = cutoff(datetime.now(timezone.utc), s.media_retention_days)
    rows = (await session.execute(
        select(Job).where(Job.created_at < edge, Job.source_deleted_at.is_(None))
    )).scalars().all()
    n = 0
    for job in rows:
        for key in _source_keys(job):
            try:
                storage.delete(key)
            except Exception:
                pass
        job.source_deleted_at = datetime.now(timezone.utc)
        n += 1
    await session.commit()
    return n


def _source_keys(job: Job) -> list[str]:
    keys = [job.source_key] if job.source_key and not str(job.source_key).startswith("photos://") else []
    if job.extra_media_keys:
        keys += [k for k in job.extra_media_keys.split(",") if k]
    keys.append(f"chats/{job.id}.txt")   # pasted group messages (PUT /jobs/{id}/chat) — private too
    return keys
