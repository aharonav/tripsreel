"""Storage abstraction with two backends:

  • "s3"    — presigned S3/MinIO uploads/downloads (production). boto3 imported lazily so the
              module (and tests that monkeypatch it) load without AWS creds.
  • "local" — filesystem under settings.local_storage_dir, served via the API's /files route.
              "Presigned" URLs become {file_url_prefix}/files/<key> (PUT to upload, GET to
              fetch) so the whole flow runs with no S3 — see routers/files.py.

Every call dispatches on settings.storage_backend, so routers/tasks are backend-agnostic."""
from __future__ import annotations
import shutil
from functools import lru_cache
from pathlib import Path
from ..config import get_settings


# ── local filesystem backend ─────────────────────────────────────────────────────

def _local_path(key: str) -> Path:
    base = Path(get_settings().local_storage_dir).resolve()
    p = (base / key).resolve()
    if not str(p).startswith(str(base)):  # guard against path traversal
        raise ValueError(f"illegal storage key: {key}")
    return p


# ── s3 backend ───────────────────────────────────────────────────────────────────

@lru_cache
def _client():
    import boto3  # lazy
    from botocore.config import Config
    s = get_settings()
    # Path-style + SigV4 so a custom endpoint (MinIO) yields browser-usable presigned URLs
    # of the form  <endpoint>/<bucket>/<key>  (not virtual-host  <bucket>.<endpoint>).
    cfg = Config(signature_version="s3v4", s3={"addressing_style": "path"}) if s.s3_endpoint else None
    return boto3.client(
        "s3",
        region_name=s.aws_region,
        endpoint_url=s.s3_endpoint,
        aws_access_key_id=s.aws_access_key_id,
        aws_secret_access_key=s.aws_secret_access_key,
        config=cfg,
    )


def _local() -> bool:
    return get_settings().storage_backend == "local"


# ── public API (backend-dispatched) ──────────────────────────────────────────────

def presign_put(key: str, content_type: str = "application/octet-stream", expires: int = 3600) -> str:
    if _local():
        return f"{get_settings().file_url_prefix}/files/{key}"
    s = get_settings()
    return _client().generate_presigned_url(
        "put_object",
        Params={"Bucket": s.s3_bucket, "Key": key, "ContentType": content_type},
        ExpiresIn=expires,
    )


def presign_get(key: str, expires: int = 86400, content_type: str | None = None) -> str:
    """`content_type` overrides the response Content-Type. Media was PUT as octet-stream, and
    Chrome's ORB blocks cross-origin octet-stream responses — so anything a <img>/<video> in the
    live preview will load MUST be presigned with its real type."""
    if _local():
        return f"{get_settings().file_url_prefix}/files/{key}"
    s = get_settings()
    params: dict = {"Bucket": s.s3_bucket, "Key": key}
    if content_type:
        params["ResponseContentType"] = content_type
    return _client().generate_presigned_url("get_object", Params=params, ExpiresIn=expires)


def exists(key: str) -> bool:
    if _local():
        return _local_path(key).is_file()
    try:
        _client().head_object(Bucket=get_settings().s3_bucket, Key=key)
        return True
    except Exception:  # noqa: BLE001
        return False


def download(key: str, dest_path: str) -> None:
    if _local():
        shutil.copyfile(_local_path(key), dest_path)
        return
    s = get_settings()
    _client().download_file(s.s3_bucket, key, dest_path)


def upload(src_path: str, key: str, content_type: str = "video/mp4") -> str:
    if _local():
        dst = _local_path(key)
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src_path, dst)
        return key
    s = get_settings()
    _client().upload_file(src_path, s.s3_bucket, key, ExtraArgs={"ContentType": content_type})
    return key


# ── multipart upload (large files: chunked + resumable, s3 backend only) ──────────

def create_multipart(key: str, content_type: str = "application/octet-stream") -> str:
    s = get_settings()
    return _client().create_multipart_upload(Bucket=s.s3_bucket, Key=key, ContentType=content_type)["UploadId"]


def presign_part(key: str, upload_id: str, part_number: int, expires: int = 3600) -> str:
    s = get_settings()
    return _client().generate_presigned_url(
        "upload_part",
        Params={"Bucket": s.s3_bucket, "Key": key, "UploadId": upload_id, "PartNumber": part_number},
        ExpiresIn=expires,
    )


def complete_multipart(key: str, upload_id: str, parts: list[dict]) -> None:
    s = get_settings()
    _client().complete_multipart_upload(
        Bucket=s.s3_bucket, Key=key, UploadId=upload_id,
        MultipartUpload={"Parts": sorted(parts, key=lambda p: p["PartNumber"])},
    )


def delete(key: str) -> None:
    if _local():
        _local_path(key).unlink(missing_ok=True)
        return
    s = get_settings()
    _client().delete_object(Bucket=s.s3_bucket, Key=key)
