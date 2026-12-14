"""Transactional email via Resend (httpx). Best-effort: no-op when unconfigured, never raises into
the caller — a failed email must not fail a paid webhook."""
from __future__ import annotations
import httpx
from ..config import get_settings


async def send_reel_ready(to: str, job_id: str) -> bool:
    s = get_settings()
    if not (s.resend_api_key and to and job_id):
        return False
    link = f"{s.public_base_url}/create?job={job_id}&paid=1"
    html = (
        '<div style="font-family:system-ui,sans-serif;max-width:480px;margin:0 auto;color:#111">'
        '<h2 style="margin:0 0 8px">Your HD reel is ready 🎬</h2>'
        '<p style="color:#555;line-height:1.5">Thanks for unlocking your TripsReel! Your full-HD, '
        'watermark-free reel is ready to download.</p>'
        f'<p style="margin:22px 0"><a href="{link}" style="background:#5CE6C0;color:#04221d;'
        'padding:13px 24px;border-radius:10px;text-decoration:none;font-weight:700">Download your reel →</a></p>'
        f'<p style="color:#888;font-size:12px">Or paste this link into your browser:<br>{link}</p>'
        '</div>'
    )
    try:
        async with httpx.AsyncClient(timeout=15) as c:
            r = await c.post(
                "https://api.resend.com/emails",
                headers={"Authorization": f"Bearer {s.resend_api_key}"},
                json={"from": s.email_from, "to": [to], "subject": "Your TripsReel HD reel is ready 🎬", "html": html},
            )
        if r.status_code >= 300:
            # SAY WHY. This used to return False in silence, so a buyer not getting their email
            # looked identical to no email being attempted — and the actual cause (an unverified
            # sending domain, rejected 403 by Resend every single time) stayed invisible for weeks.
            print(f"email: Resend refused ({r.status_code}) from={s.email_from} to={to[:3]}***: "
                  f"{r.text[:200]}", flush=True)
            return False
        print(f"email: sent to {to[:3]}*** for job {job_id}", flush=True)
        return True
    except Exception as e:  # noqa: BLE001 — email is best-effort, but never silent
        print(f"email: send failed ({type(e).__name__}: {e}) — job {job_id}", flush=True)
        return False
