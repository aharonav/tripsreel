"""Google OAuth sign-in + session.

  GET  /auth/google/login    → redirect to Google's consent screen
  GET  /auth/google/callback → exchange code, upsert user, set session cookie, redirect to app
  GET  /auth/me              → current user (or null)
  POST /auth/logout          → clear the session cookie

The session is a signed JWT in an httpOnly cookie (see auth.py). Reachable externally under
/api/auth/* (nginx/next proxy), so the registered redirect URI is
<public_base_url>/api/auth/google/callback."""
from __future__ import annotations
import secrets
import urllib.parse
import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import RedirectResponse, JSONResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from ..db import get_db
from ..models import User
from ..config import get_settings
from ..auth import make_session_token, current_user

router = APIRouter(prefix="/auth", tags=["auth"])

_AUTH = "https://accounts.google.com/o/oauth2/v2/auth"
_TOKEN = "https://oauth2.googleapis.com/token"
_USERINFO = "https://www.googleapis.com/oauth2/v2/userinfo"


def _redirect_uri() -> str:
    return f"{get_settings().public_base_url}/api/auth/google/callback"


@router.get("/google/login")
async def google_login(next: str = "/reels") -> RedirectResponse:
    s = get_settings()
    if not s.google_oauth_client_id:
        raise HTTPException(503, "Google sign-in not configured")
    # Only same-site relative paths (no open redirect) — where to land after sign-in.
    if not next.startswith("/") or next.startswith("//"):
        next = "/reels"
    state = secrets.token_urlsafe(24)
    params = {
        "client_id": s.google_oauth_client_id,
        "redirect_uri": _redirect_uri(),
        "response_type": "code",
        "scope": "openid email profile",
        "access_type": "online",
        "state": state,
        "prompt": "select_account",
    }
    resp = RedirectResponse(f"{_AUTH}?{urllib.parse.urlencode(params)}")
    # CSRF: stash state in a short-lived cookie, verified on callback.
    resp.set_cookie("oauth_state", state, max_age=600, httponly=True, secure=True, samesite="lax")
    resp.set_cookie("oauth_next", next, max_age=600, httponly=True, secure=True, samesite="lax")
    return resp


@router.get("/google/callback")
async def google_callback(request: Request, code: str = "", state: str = "", db: AsyncSession = Depends(get_db)):
    s = get_settings()
    if not code or state != request.cookies.get("oauth_state"):
        raise HTTPException(400, "invalid oauth state")
    async with httpx.AsyncClient(timeout=15) as client:
        tok = await client.post(_TOKEN, data={
            "code": code,
            "client_id": s.google_oauth_client_id,
            "client_secret": s.google_oauth_client_secret,
            "redirect_uri": _redirect_uri(),
            "grant_type": "authorization_code",
        })
        if tok.status_code != 200:
            raise HTTPException(400, "token exchange failed")
        access = tok.json().get("access_token")
        info = await client.get(_USERINFO, headers={"Authorization": f"Bearer {access}"})
        if info.status_code != 200:
            raise HTTPException(400, "userinfo failed")
    email = (info.json().get("email") or "").lower()
    if not email:
        raise HTTPException(400, "no email from Google")

    user = (await db.execute(select(User).where(User.email == email))).scalar_one_or_none()
    if user is None:
        user = User(email=email)
        db.add(user)
        await db.commit()
        await db.refresh(user)

    nxt = request.cookies.get("oauth_next") or "/projects"
    if not nxt.startswith("/") or nxt.startswith("//"):
        nxt = "/projects"
    resp = RedirectResponse(f"{s.public_base_url}{nxt}")
    resp.set_cookie(s.session_cookie, make_session_token(user.id),
                    max_age=s.session_days * 86400, httponly=True, secure=True, samesite="lax", path="/")
    resp.delete_cookie("oauth_state")
    resp.delete_cookie("oauth_next")
    return resp


@router.get("/me")
async def me(user: User | None = Depends(current_user)) -> JSONResponse:
    if user is None:
        return JSONResponse({"user": None})
    return JSONResponse({"user": {"id": user.id, "email": user.email}})


@router.post("/logout")
async def logout() -> JSONResponse:
    resp = JSONResponse({"ok": True})
    resp.delete_cookie(get_settings().session_cookie, path="/")
    return resp
