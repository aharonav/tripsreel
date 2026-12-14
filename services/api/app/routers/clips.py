"""GET /clips — the saved clip library (re-engagement; design §6)."""
from __future__ import annotations
from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from ..db import get_db
from ..models import Clip
from ..schemas import ClipSummary
from ..services import storage

router = APIRouter(prefix="/clips", tags=["clips"])


@router.get("", response_model=list[ClipSummary])
async def list_clips(db: AsyncSession = Depends(get_db)) -> list[ClipSummary]:
    rows = (await db.execute(select(Clip).order_by(Clip.created_at.desc()))).scalars().all()
    out: list[ClipSummary] = []
    for c in rows:
        s = ClipSummary.model_validate(c)
        if c.thumbnail_key:
            s.thumbnail_url = storage.presign_get(c.thumbnail_key)
        out.append(s)
    return out
