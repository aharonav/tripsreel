"""Local-storage file route — only meaningful when storage_backend == "local". Serves the
"presigned" PUT (browser uploads here) and GET (preview/thumbnail/download) that storage.py
hands out, so the whole pipeline runs with no S3."""
from __future__ import annotations
from pathlib import Path
from fastapi import APIRouter, Request, HTTPException
from fastapi.responses import FileResponse, Response
from ..config import get_settings

router = APIRouter(prefix="/files", tags=["files"])


def _path(key: str) -> Path:
    base = Path(get_settings().local_storage_dir).resolve()
    p = (base / key).resolve()
    if not str(p).startswith(str(base)):
        raise HTTPException(400, "illegal key")
    return p


@router.put("/{key:path}")
async def put_file(key: str, request: Request) -> Response:
    p = _path(key)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(await request.body())
    return Response(status_code=200)


@router.get("/{key:path}")
async def get_file(key: str) -> FileResponse:
    p = _path(key)
    if not p.exists():
        raise HTTPException(404, "not found")
    return FileResponse(p)
