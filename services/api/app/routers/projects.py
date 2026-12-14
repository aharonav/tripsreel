"""GET /projects — the signed-in user's films (jobs), newest first."""
from __future__ import annotations
from fastapi import APIRouter, Depends
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from ..db import get_db
from ..models import Job, User
from ..schemas import ProjectSummary
from ..state import JobState
from ..services import storage
from ..auth import require_user

router = APIRouter(prefix="/projects", tags=["projects"])


@router.get("", response_model=list[ProjectSummary])
async def list_projects(user: User = Depends(require_user), db: AsyncSession = Depends(get_db)) -> list[ProjectSummary]:
    rows = (await db.execute(
        select(Job).where(Job.user_id == user.id).order_by(func.coalesce(Job.edited_at, Job.created_at).desc())
    )).scalars().all()
    out: list[ProjectSummary] = []
    for j in rows:
        p = ProjectSummary.model_validate(j)
        if j.preview_key:
            p.preview_url = storage.presign_get(j.preview_key)
        if j.hd_key and j.state == JobState.rendered:
            p.download_url = storage.presign_get(j.hd_key)
        out.append(p)
    return out
