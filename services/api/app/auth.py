"""Auth helpers — a signed (HS256 JWT) session cookie identifying the logged-in user, plus
FastAPI dependencies to read the current user. Login itself is Google OAuth (routers/auth.py);
this module just mints/verifies the session and looks the user up."""
from __future__ import annotations
import datetime as dt
import jwt
from fastapi import Depends, HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession
from .config import get_settings
from .db import get_db
from .models import User


def make_session_token(user_id: str) -> str:
    s = get_settings()
    now = dt.datetime.now(dt.timezone.utc)
    payload = {"sub": user_id, "iat": now, "exp": now + dt.timedelta(days=s.session_days)}
    return jwt.encode(payload, s.session_secret, algorithm="HS256")


def _user_id_from_request(request: Request) -> str | None:
    s = get_settings()
    token = request.cookies.get(s.session_cookie)
    if not token:
        return None
    try:
        return jwt.decode(token, s.session_secret, algorithms=["HS256"]).get("sub")
    except jwt.PyJWTError:
        return None


async def current_user(request: Request, db: AsyncSession = Depends(get_db)) -> User | None:
    """The logged-in user, or None — for endpoints that work signed-in or out."""
    uid = _user_id_from_request(request)
    return await db.get(User, uid) if uid else None


async def require_user(user: User | None = Depends(current_user)) -> User:
    """Gate an endpoint to authenticated users."""
    if user is None:
        raise HTTPException(401, "login required")
    return user
