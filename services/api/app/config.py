"""Runtime configuration (pydantic-settings). All secrets come from env / .env."""
from __future__ import annotations
from functools import lru_cache
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str = "postgresql+asyncpg://tripreel:tripreel@localhost:5432/tripreel"
    redis_url: str = "redis://localhost:6379"
    # Bootstrap the schema on startup (create_all). Fine for dev/first-boot; production sets
    # this False and manages schema via Alembic migrations.
    auto_create_schema: bool = True

    # Storage: "s3" (presigned S3/MinIO) or "local" (filesystem served via the API's /files
    # route — no S3 needed for local/dev runs).
    storage_backend: str = "s3"
    local_storage_dir: str = "/tmp/tripreel-storage"
    file_url_prefix: str = "/api"         # local "presigned" urls → {prefix}/files/{key}

    s3_bucket: str = "tripreel"
    s3_endpoint: str | None = None        # set for MinIO/local; None = real AWS
    aws_region: str = "us-east-1"
    aws_access_key_id: str | None = None
    aws_secret_access_key: str | None = None

    stripe_secret_key: str = ""
    stripe_webhook_secret: str = ""
    unlock_price_cents: int = 900         # $9 one-time per-film unlock (Stripe path only)
    # What the UI SHOWS. Must match the price set on the Gumroad product — the app used to
    # hardcode "₪34" while Gumroad charged its own USD amount, so the two disagreed on screen.
    # Prices are quoted in USD only (Gumroad is the Merchant of Record and settles in USD).
    unlock_price_label: str = "$9"

    # Lemon Squeezy (Merchant of Record — preferred where Stripe isn't available, e.g. Israel).
    # When the api key + store + variant are all set, /checkout uses Lemon Squeezy; otherwise it
    # falls back to Stripe. The $9 price lives on the LS product variant, not here.
    lemonsqueezy_api_key: str = ""
    lemonsqueezy_store_id: str = ""
    lemonsqueezy_variant_id: str = ""
    lemonsqueezy_webhook_secret: str = ""

    # Gumroad (Merchant of Record — accepts individual creators, no local business entity needed).
    # When the product URL is set, /checkout redirects to Gumroad (with the reel's job_id), and the
    # Gumroad "Ping" webhook marks the reel paid. Ping has no signature, so we guard it with a secret
    # token embedded in the Ping URL (?token=...). Takes priority over Lemon Squeezy / Stripe.
    gumroad_product_url: str = ""       # e.g. https://avitzur.gumroad.com/l/hd
    gumroad_ping_token: str = ""        # our secret, in the Ping URL query, verified on the webhook
    gumroad_seller_id: str = ""         # optional extra check against the Ping's seller_id

    # Transactional email (Resend) — emails the buyer their reel download link on purchase, as a
    # fallback if the redirect/tab flow fails. Best-effort: skipped when the key is unset.
    resend_api_key: str = ""
    email_from: str = "TripsReel <noreply@tripsreel.com>"

    # Auth: Google OAuth (sign-in) + signed session cookie.
    google_oauth_client_id: str = ""
    google_oauth_client_secret: str = ""
    session_secret: str = "dev-insecure-change-me"   # HS256 key for the session JWT
    session_cookie: str = "tripreel_session"
    session_days: int = 30

    # Local SSD working cache: every stage (plan → preview → HD) runs on this one box, so a job's
    # media only crosses the network once. R2 stays the durable store; a cache miss just falls back
    # to it. Swept nightly — long enough to cover re-rolls and a same-day HD unlock.
    media_cache_dir: str = "/home/ubuntu/tripreel-cache"
    media_cache_hours: int = 48

    media_retention_days: int = 14
    render_engine_dir: str = "/app/render"  # the Node/Remotion repo the worker shells to

    # Story Intelligence: with a Gemini key set, the plan step uses the multimodal HYBRID
    # provider (Gemini structure ⊕ deterministic captions); otherwise the offline heuristic.
    gemini_api_key: str | None = None
    gemini_model: str = "gemini-pro-latest"

    public_base_url: str = "http://localhost:8000"


@lru_cache
def get_settings() -> Settings:
    return Settings()
