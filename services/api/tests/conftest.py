"""Test environment setup — runs before any app import so the cached Settings pick it up.
Tests use SQLite (no Postgres/asyncpg needed) and point the render engine at the repo root."""
import os
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]

# THE TESTS OWN THEIR DATABASE. This used to be `setdefault`, so a shell that had sourced .env.prod
# (for R2 credentials) handed the production Postgres URL to the suite — and test_pipeline_chain's
# drop_all()/create_all() wiped every production table (2026-10-30). Tests ALWAYS run on their own
# SQLite file; a real database URL is never inherited from the environment, whatever is set.
os.environ["DATABASE_URL"] = "sqlite+aiosqlite:////tmp/tripreel_test.db"
os.environ.setdefault("RENDER_ENGINE_DIR", str(REPO))
