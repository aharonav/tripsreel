"""One-time HD unlock. POST /jobs/{id}/checkout creates a hosted checkout with whichever provider
is configured — Lemon Squeezy (Merchant of Record; preferred where Stripe isn't available) or
Stripe. The matching webhook verifies the signature and, on success, marks the job paid and
enqueues the HD render. Webhook handlers are pure functions so they're unit-testable with a fake
event."""
from __future__ import annotations
import hashlib
import hmac
import json
import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession
from ..db import get_db
from ..services.track import track
from ..models import Job
from ..schemas import CheckoutResponse
from ..state import JobState, transition
from ..config import get_settings
from ..queue.client import enqueue

router = APIRouter(tags=["payments"])

LEMONSQUEEZY_API = "https://api.lemonsqueezy.com/v1"


def _ls_configured(s) -> bool:
    return bool(s.lemonsqueezy_api_key and s.lemonsqueezy_store_id and s.lemonsqueezy_variant_id)


@router.post("/jobs/{job_id}/checkout", response_model=CheckoutResponse)
async def checkout(job_id: str, db: AsyncSession = Depends(get_db)) -> CheckoutResponse:
    s = get_settings()
    job = await db.get(Job, job_id)
    if not job:
        raise HTTPException(404, "job not found")
    if job.state not in (JobState.previewed, JobState.planned):
        raise HTTPException(409, f"cannot pay from state {job.state}")
    # The paywall was reached. Recorded here rather than on each provider branch — this is the
    # "intent to buy" step of the funnel and it must not depend on which processor is configured.
    await track(db, "checkout", job_id=job.id)
    # Start the HD file now, while they pay (see tasks.prerender_hd) — it's usually done by the
    # time the payment lands. Speculative and state-free: nothing unlocks until the webhook.
    if job.state == JobState.previewed and not job.hd_key:
        await enqueue("prerender_hd", job.id)
    if s.gumroad_product_url:
        sep = "&" if "?" in s.gumroad_product_url else "?"
        return CheckoutResponse(checkout_url=f"{s.gumroad_product_url}{sep}job_id={job.id}&wanted=true")
    if _ls_configured(s):
        return CheckoutResponse(checkout_url=await _lemonsqueezy_checkout(s, job.id))
    if s.stripe_secret_key:
        return CheckoutResponse(checkout_url=_stripe_checkout(s, job.id))
    raise HTTPException(503, "payments not configured")


async def _lemonsqueezy_checkout(s, job_id: str) -> str:
    """Create a Lemon Squeezy hosted checkout for the HD-unlock variant. job_id rides along in
    custom data so the webhook can tie the order back to the reel."""
    payload = {
        "data": {
            "type": "checkouts",
            "attributes": {
                "checkout_data": {"custom": {"job_id": job_id}},
                "product_options": {"redirect_url": f"{s.public_base_url}/create?job={job_id}&paid=1"},
            },
            "relationships": {
                "store": {"data": {"type": "stores", "id": str(s.lemonsqueezy_store_id)}},
                "variant": {"data": {"type": "variants", "id": str(s.lemonsqueezy_variant_id)}},
            },
        }
    }
    headers = {
        "Authorization": f"Bearer {s.lemonsqueezy_api_key}",
        "Accept": "application/vnd.api+json",
        "Content-Type": "application/vnd.api+json",
    }
    async with httpx.AsyncClient(timeout=20) as client:
        r = await client.post(f"{LEMONSQUEEZY_API}/checkouts", json=payload, headers=headers)
    if r.status_code >= 300:
        raise HTTPException(502, f"lemonsqueezy checkout failed: {r.status_code} {r.text[:200]}")
    return r.json()["data"]["attributes"]["url"]


def _stripe_checkout(s, job_id: str) -> str:
    import stripe
    stripe.api_key = s.stripe_secret_key
    session = stripe.checkout.Session.create(
        mode="payment",
        line_items=[{
            "price_data": {
                "currency": "usd",
                "product_data": {"name": "TripReel — HD unlock"},
                "unit_amount": s.unlock_price_cents,
            },
            "quantity": 1,
        }],
        metadata={"job_id": job_id},
        success_url=f"{s.public_base_url}/create?job={job_id}&paid=1",
        cancel_url=f"{s.public_base_url}/create?job={job_id}",
    )
    return session.url


async def _mark_paid(job_id: str, db: AsyncSession) -> bool:
    """Idempotently advance a reel to paid + kick the HD render. Shared by both webhooks."""
    if not job_id:
        return False
    job = await db.get(Job, job_id)
    if not job or job.state in (JobState.paid, JobState.rendered):
        return False
    job.state = transition(job.state, JobState.paid)
    await db.commit()
    await enqueue("render_hd", job.id)
    return True


# ---- Lemon Squeezy webhook ----
def _ls_verify(payload: bytes, sig: str, secret: str) -> bool:
    if not (sig and secret):
        return False
    digest = hmac.new(secret.encode(), payload, hashlib.sha256).hexdigest()
    return hmac.compare_digest(digest, sig)


async def ls_handle_event(event: dict, db: AsyncSession) -> bool:
    """On `order_created`, mark the reel (carried in meta.custom_data.job_id) paid + enqueue HD."""
    meta = event.get("meta", {}) or {}
    if meta.get("event_name") != "order_created":
        return False
    job_id = (meta.get("custom_data") or {}).get("job_id")
    return await _mark_paid(job_id, db)


@router.post("/webhooks/lemonsqueezy")
async def lemonsqueezy_webhook(request: Request, db: AsyncSession = Depends(get_db)) -> dict:
    s = get_settings()
    payload = await request.body()
    sig = request.headers.get("x-signature", "")
    if not _ls_verify(payload, sig, s.lemonsqueezy_webhook_secret):
        raise HTTPException(400, "invalid signature")
    event = json.loads(payload.decode() or "{}")
    advanced = await ls_handle_event(event, db)
    return {"received": True, "advanced": advanced}


# ---- Gumroad "Ping" webhook ----
@router.post("/webhooks/gumroad")
async def gumroad_webhook(request: Request, token: str = "", db: AsyncSession = Depends(get_db)) -> dict:
    """Gumroad Ping (form-encoded, no signature) → guard with the secret token in the URL, then on a
    real (non-refunded) sale mark the reel — carried in the checkout's ?job_id — paid + render HD."""
    s = get_settings()
    if s.gumroad_ping_token and token != s.gumroad_ping_token:
        raise HTTPException(403, "bad token")
    form = await request.form()
    if s.gumroad_seller_id and form.get("seller_id") != s.gumroad_seller_id:
        raise HTTPException(400, "seller mismatch")
    if str(form.get("refunded", "")).lower() == "true" or str(form.get("disputed", "")).lower() == "true":
        return {"received": True, "advanced": False}
    job_id = form.get("url_params[job_id]") or form.get("job_id")
    advanced = await _mark_paid(str(job_id) if job_id else "", db)
    if advanced:
        await track(db, "paid", job_id=str(job_id))
    # Best-effort: email the buyer their reel download link — the fallback if the redirect/tab flow
    # doesn't land them on the download.
    email = form.get("email")
    if job_id and email:
        from ..services.email import send_reel_ready
        await send_reel_ready(str(email), str(job_id))
    return {"received": True, "advanced": advanced}


# ---- Stripe webhook (kept for the Stripe fallback path) ----
async def handle_event(event: dict, db: AsyncSession) -> bool:
    """On checkout.session.completed, mark the job paid + enqueue HD. Reused by tests."""
    if event.get("type") != "checkout.session.completed":
        return False
    job_id = event["data"]["object"].get("metadata", {}).get("job_id")
    return await _mark_paid(job_id, db)


@router.post("/webhooks/stripe")
async def stripe_webhook(request: Request, db: AsyncSession = Depends(get_db)) -> dict:
    import stripe
    s = get_settings()
    payload = await request.body()
    sig = request.headers.get("stripe-signature", "")
    try:
        event = stripe.Webhook.construct_event(payload, sig, s.stripe_webhook_secret)
    except Exception as e:  # signature / parse failure
        raise HTTPException(400, f"invalid webhook: {e}")
    advanced = await handle_event(event, db)
    return {"received": True, "advanced": advanced}
