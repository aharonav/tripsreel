"""First-party funnel events. Server-side, never a third-party tag.

One rule: recording an event must NEVER break the thing it is recording. Every call swallows its
own errors — a stats row is not worth failing an upload or a paid webhook over.
"""
from __future__ import annotations
import json
from sqlalchemy.ext.asyncio import AsyncSession
from ..models import Event

REF_COOKIE = "tr_ref"          # the clip that sent this visitor here


async def track(db: AsyncSession, name: str, *, job_id: str | None = None,
                ref: str | None = None, **meta) -> None:
    try:
        db.add(Event(name=name, job_id=job_id, ref=ref, meta=json.dumps(meta) if meta else None))
        await db.commit()
    except Exception:  # noqa: BLE001 — analytics must never take the request down
        try:
            await db.rollback()
        except Exception:  # noqa: BLE001
            pass
