"""POST /uploads — create a Job and hand back a presigned S3 PUT for the chat .zip."""
from __future__ import annotations
import json
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession
from ..db import get_db
from ..services.track import track, REF_COOKIE
from ..models import Job, User
from ..schemas import CreateUploadResponse, AddMediaResponse, PresignedUpload
from ..services import storage
from ..auth import current_user

router = APIRouter(prefix="/uploads", tags=["uploads"])


class MultipartStartReq(BaseModel):
    parts: int


class MultipartStartResp(BaseModel):
    job_id: str
    upload_id: str
    part_urls: list[str]


class MultipartPart(BaseModel):
    PartNumber: int
    ETag: str


class MultipartCompleteReq(BaseModel):
    job_id: str
    upload_id: str
    parts: list[MultipartPart]


@router.post("/multipart/start", response_model=MultipartStartResp)
async def multipart_start(body: MultipartStartReq, length_sec: int = 30, db: AsyncSession = Depends(get_db), user: User | None = Depends(current_user)) -> MultipartStartResp:
    """Begin a chunked, resumable upload of the chat .zip (large group exports). Returns a presigned
    PUT URL per part; the browser uploads each chunk (with per-part retry) then calls /complete."""
    n = max(1, min(int(body.parts), 10000))
    job = Job(user_id=user.id if user else None)
    db.add(job)
    await db.flush()
    key = f"sources/{job.id}/chat.zip"
    job.source_key = key
    job.edits_json = json.dumps({"length_sec": _clean_len(length_sec)})
    upload_id = storage.create_multipart(key, "application/zip")
    urls = [storage.presign_part(key, upload_id, i + 1) for i in range(n)]
    await db.commit()
    return MultipartStartResp(job_id=job.id, upload_id=upload_id, part_urls=urls)


@router.post("/multipart/complete")
async def multipart_complete(body: MultipartCompleteReq, db: AsyncSession = Depends(get_db)) -> dict:
    job = await db.get(Job, body.job_id)
    if not job:
        raise HTTPException(404, "job not found")
    key = job.source_key or f"sources/{body.job_id}/chat.zip"
    storage.complete_multipart(key, body.upload_id, [{"PartNumber": p.PartNumber, "ETag": p.ETag} for p in body.parts])
    return {"ok": True}


def _clean_len(v: int) -> int:
    """Only the three the UI offers — a hand-crafted ?length_sec=600 must not size a 240-shot reel."""
    return v if v in (30, 60, 90) else 30


@router.post("", response_model=CreateUploadResponse)
async def create_upload(request: Request, length_sec: int = 30, db: AsyncSession = Depends(get_db), user: User | None = Depends(current_user)) -> CreateUploadResponse:
    # Tie the film to the signed-in user (if any) so it appears in their projects.
    job = Job(user_id=user.id if user else None)
    db.add(job)
    await db.flush()  # assigns job.id
    key = f"sources/{job.id}/chat.zip"
    job.source_key = key
    job.edits_json = json.dumps({"length_sec": _clean_len(length_sec)})
    await db.commit()
    await track(db, "upload", job_id=job.id, ref=request.cookies.get(REF_COOKIE), kind="zip")
    return CreateUploadResponse(job_id=job.id, upload_url=storage.presign_put(key, "application/zip"))


@router.post("/photos", response_model=AddMediaResponse)
async def create_photos_upload(filenames: list[str], request: Request, length_sec: int = 30, db: AsyncSession = Depends(get_db), user: User | None = Depends(current_user)) -> AddMediaResponse:
    """Photos-first front door: create a job from loose photos (no chat export). The `photos://`
    marker tells the worker to skip the zip step and build the timeline from the images' EXIF.
    Returns a presigned PUT per file (octet-stream, so any image type matches the signature)."""
    job = Job(user_id=user.id if user else None)
    db.add(job)
    await db.flush()
    job.source_key = f"photos://{job.id}"  # marker: photos job, no .zip to unzip
    job.edits_json = json.dumps({"length_sec": _clean_len(length_sec)})
    uploads: list[PresignedUpload] = []
    keys: list[str] = []
    for name in filenames:
        key = f"source-photos/{job.id}/{name}"
        keys.append(key)
        uploads.append(PresignedUpload(filename=name, upload_url=storage.presign_put(key, "application/octet-stream")))
    job.extra_media_keys = ",".join(keys)  # the worker downloads these into the media dir
    await db.commit()
    await track(db, "upload", job_id=job.id, ref=request.cookies.get(REF_COOKIE), kind="photos")
    return AddMediaResponse(job_id=job.id, uploads=uploads)
