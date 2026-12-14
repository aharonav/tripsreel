"""FastAPI app — wires the routers. The pipeline runs in the ARQ worker (queue/worker.py);
this process is the stateless HTTP layer (design §2)."""
from __future__ import annotations
from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from .routers import uploads, jobs, payments, clips, files, auth, projects, tracks
from .config import get_settings


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Bootstrap the schema on first boot (Postgres or SQLite). Production disables this
    # (auto_create_schema=False) and applies Alembic migrations instead.
    if get_settings().auto_create_schema:
        from .db import engine
        from .models import Base
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
    yield


app = FastAPI(title="TripReel API", version="1.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # tighten per-env
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/config")
async def public_config() -> dict:
    """Public, cacheable settings the web client needs at runtime. The PRICE lives here (not in the
    web bundle) so it can be corrected to match the payment page without a rebuild."""
    s = get_settings()
    return {"price_label": s.unlock_price_label, "currency": "USD"}


app.include_router(auth.router)
app.include_router(uploads.router)
app.include_router(jobs.router)
app.include_router(payments.router)
app.include_router(clips.router)
app.include_router(projects.router)
app.include_router(files.router)
app.include_router(tracks.router)


@app.get("/health")
async def health() -> dict:
    return {"ok": True}
