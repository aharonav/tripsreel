"""Thin enqueue helper so routers don't import ARQ internals. Lazily creates a Redis pool."""
from __future__ import annotations
from ..config import get_settings

_pool = None


async def _get_pool():
    global _pool
    if _pool is None:
        from arq import create_pool
        from arq.connections import RedisSettings
        _pool = await create_pool(RedisSettings.from_dsn(get_settings().redis_url))
    return _pool


async def enqueue(task: str, *args) -> None:
    pool = await _get_pool()
    await pool.enqueue_job(task, *args)
