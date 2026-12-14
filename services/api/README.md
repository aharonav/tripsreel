# TripReel API + workers

FastAPI HTTP layer + ARQ pipeline workers (design spec §2). The API is stateless; the
heavy pipeline (ingest → story → render) runs in the worker off a Redis queue.

## Job state machine

```
uploaded → ingested → planned → previewed → paid → rendered
   └──────────── any non-terminal ────────────┘ → failed
```
Every state change goes through `app/state.py:transition()` (illegal moves raise). Free
tier stops at `previewed` (watermarked ~60s); Stripe unlock → `paid` → HD render → `rendered`.

## Endpoints

| Method | Path | Purpose |
|---|---|---|
| POST | `/uploads` | create a Job + presigned S3 PUT for the chat `.zip` |
| POST | `/jobs/{id}/ingest` | enqueue ingest → plan → preview |
| GET | `/jobs/{id}` | job status (+ presigned preview/download urls) |
| POST | `/jobs/{id}/customize` | override template / music / length (re-flows) |
| GET | `/jobs/{id}/preview` | presigned preview url |
| POST | `/jobs/{id}/media` | **add more photos after the zip** — presigned PUTs; EXIF-merged + re-plan (solo v1, collection-link-ready) |
| POST | `/jobs/{id}/checkout` | Stripe Checkout session |
| POST | `/webhooks/stripe` | verify sig → mark paid → enqueue HD render |
| GET | `/clips` | saved clip library |

## Run (local)

```bash
pip install -e ".[dev]"
alembic upgrade head
uvicorn app.main:app --reload          # API
arq app.queue.worker.WorkerSettings    # worker (separate process)
pytest                                  # tests (state machine, schemas, payments, retention)
```

Or the whole stack: `docker compose up --build` from the repo root.

## Notes

- The render step shells out to the Node/Remotion engine at the repo root via
  `app/services/render.py` (`RENDER_ENGINE_DIR`). HD render runs **once, on unlock** (unit economics §8).
- Source media auto-deletes after `MEDIA_RETENTION_DAYS` (nightly retention cron; renders kept).
- LLM provider for Story Engine/Intelligence is hidden behind the abstraction — blank env ⇒ deterministic offline providers.
