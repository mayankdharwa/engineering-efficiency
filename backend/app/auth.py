"""Google sign-in, signed session cookies, roles and the login dependency."""

from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import time
from base64 import urlsafe_b64decode, urlsafe_b64encode
from pathlib import Path
from typing import cast

import httpx
from fastapi import Depends, HTTPException, Request, Response
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .config import DEFAULT_DATA_DIR, settings
from .database import get_db
from .models import User, UserRole
from .schemas import UserOut, UserRoleName

COOKIE_NAME = "ee_session"
SESSION_MAX_AGE = 60 * 60 * 24 * 30
PBKDF2_ITERATIONS = 600_000

_generated_secret: str | None = None


def session_secret() -> str:
    """Return the key used to sign session cookies.

    ``EE_SECRET_KEY`` wins when set. Otherwise a generated key is stored next
    to the SQLite file (or held in memory if the directory is not writable).
    """
    global _generated_secret
    if settings.secret_key:
        return settings.secret_key
    if _generated_secret:
        return _generated_secret
    path = _secret_path()
    try:
        if path.exists():
            stored = path.read_text(encoding="utf-8").strip()
            if stored:
                _generated_secret = stored
                return stored
        generated = secrets.token_hex(32)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(generated, encoding="utf-8")
        _generated_secret = generated
        return generated
    except OSError:
        _generated_secret = secrets.token_hex(32)
        return _generated_secret


def _secret_path() -> Path:
    url = settings.database_url
    prefix = "sqlite:///"
    if url.startswith(prefix):
        db_path = Path(url[len(prefix) :])
        if db_path.is_absolute():
            return db_path.parent / ".session_secret"
    return DEFAULT_DATA_DIR / ".session_secret"


def sign_session(user_id: int) -> str:
    payload = urlsafe_b64encode(
        json.dumps(
            {"uid": user_id, "exp": int(time.time()) + SESSION_MAX_AGE},
            separators=(",", ":"),
        ).encode("utf-8")
    ).rstrip(b"=")
    signature = hmac.new(
        session_secret().encode("utf-8"), payload, hashlib.sha256
    ).hexdigest()
    return f"{payload.decode('ascii')}.{signature}"


def read_session(token: str) -> int | None:
    try:
        payload, signature = token.rsplit(".", 1)
        expected = hmac.new(
            session_secret().encode("utf-8"),
            payload.encode("ascii"),
            hashlib.sha256,
        ).hexdigest()
        if not hmac.compare_digest(expected, signature):
            return None
        padded = payload + "=" * (-len(payload) % 4)
        data = json.loads(urlsafe_b64decode(padded))
        if int(data["exp"]) < int(time.time()):
            return None
        return int(data["uid"])
    except (ValueError, TypeError, KeyError, json.JSONDecodeError):
        return None


def set_session_cookie(response: Response, user_id: int) -> None:
    response.set_cookie(
        COOKIE_NAME,
        sign_session(user_id),
        max_age=SESSION_MAX_AGE,
        httponly=True,
        samesite="lax",
        path="/",
        secure=settings.session_secure,
    )


def clear_session_cookie(response: Response) -> None:
    response.delete_cookie(COOKIE_NAME, path="/")


def user_from_request(request: Request, db: Session) -> User | None:
    token = request.cookies.get(COOKIE_NAME)
    if not token:
        return None
    user_id = read_session(token)
    if user_id is None:
        return None
    return db.get(User, user_id)


def require_user(request: Request, db: Session = Depends(get_db)) -> User:
    user = user_from_request(request, db)
    if user is None:
        raise HTTPException(status_code=401, detail="Not authenticated.")
    return user


def is_owner(user: User) -> bool:
    """The account named by ``EE_OWNER_EMAIL``: always admin, never removable."""
    return bool(settings.owner_email) and user.email == settings.owner_email


def effective_role(user: User) -> str:
    return UserRole.ADMIN if is_owner(user) else user.role


def require_admin(user: User = Depends(require_user)) -> User:
    if effective_role(user) != UserRole.ADMIN:
        raise HTTPException(status_code=403, detail="Admin access required.")
    return user


# Roles allowed to download fresh data from Linear (Refresh buttons).
REFRESH_ROLES = frozenset({UserRole.ADMIN, UserRole.MANAGER})

# Every valid role name, used to normalise a stored role for the API.
ROLE_NAMES = frozenset(role.value for role in UserRole)


def require_refresher(user: User = Depends(require_user)) -> User:
    """Allow admins and managers to trigger a Linear refresh."""
    if effective_role(user) not in REFRESH_ROLES:
        raise HTTPException(
            status_code=403, detail="Manager or admin access required to refresh."
        )
    return user


def user_to_out(user: User) -> UserOut:
    role: UserRoleName = "reader"
    current = effective_role(user)
    if current in ROLE_NAMES:
        role = cast(UserRoleName, current)
    return UserOut(id=user.id, email=user.email, role=role, owner=is_owner(user))


def admin_count(db: Session) -> int:
    return int(
        db.scalar(select(func.count()).select_from(User).where(User.role == UserRole.ADMIN))
        or 0
    )


def ensure_another_admin(db: Session, user: User) -> None:
    """Block removing or demoting the owner, or the last admin."""
    if is_owner(user):
        raise HTTPException(
            status_code=400, detail="The owner is set in the server config and cannot be changed."
        )
    if user.role != UserRole.ADMIN:
        return
    if settings.owner_email:
        return
    if admin_count(db) <= 1:
        raise HTTPException(
            status_code=400, detail="The last admin cannot be removed."
        )


def ensure_owner(db: Session) -> None:
    """Seed the owner from config so they are listed (as admin) before first sign-in."""
    if not settings.owner_email:
        return
    user = db.scalar(select(User).where(User.email == settings.owner_email))
    if user is None:
        db.add(User(email=settings.owner_email, role=UserRole.ADMIN))
    elif user.role != UserRole.ADMIN:
        user.role = UserRole.ADMIN
    db.commit()


# --- Google sign-in (OAuth 2.0 authorization code flow) ---------------------

GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_ISSUERS = frozenset({"accounts.google.com", "https://accounts.google.com"})
STATE_COOKIE = "ee_oauth_state"
STATE_MAX_AGE = 10 * 60
CALLBACK_PATH = "/api/auth/google/callback"


class GoogleSignInError(Exception):
    """Sign-in refused. ``code`` is a short, non-personal reason for the login page."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


def google_configured() -> bool:
    return bool(settings.google_client_id and settings.google_client_secret)


def google_redirect_uri(request: Request) -> str:
    origin = settings.public_url or str(request.base_url).rstrip("/")
    return f"{origin}{CALLBACK_PATH}"


def exchange_google_code(code: str, redirect_uri: str) -> dict:
    """Trade the one-time code for Google's ID token and return its claims.

    The token comes straight from Google's token endpoint over TLS, so (per
    OpenID Connect Core 3.1.3.7) its signature need not be checked again here.
    """
    try:
        response = httpx.post(
            GOOGLE_TOKEN_URL,
            data={
                "code": code,
                "client_id": settings.google_client_id,
                "client_secret": settings.google_client_secret,
                "redirect_uri": redirect_uri,
                "grant_type": "authorization_code",
            },
            timeout=15,
        )
    except httpx.HTTPError as error:
        raise GoogleSignInError("google_unreachable") from error
    if response.status_code != 200:
        raise GoogleSignInError("google_rejected")
    id_token = response.json().get("id_token")
    if not isinstance(id_token, str) or id_token.count(".") != 2:
        raise GoogleSignInError("google_rejected")
    payload = id_token.split(".")[1]
    try:
        return json.loads(urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    except (ValueError, json.JSONDecodeError) as error:
        raise GoogleSignInError("google_rejected") from error


def google_email(claims: dict) -> str:
    """The verified, allowed-domain email in Google's claims, or an error."""
    if claims.get("iss") not in GOOGLE_ISSUERS:
        raise GoogleSignInError("google_rejected")
    if claims.get("aud") != settings.google_client_id:
        raise GoogleSignInError("google_rejected")
    try:
        expired = int(claims.get("exp", 0)) < int(time.time())
    except (TypeError, ValueError):
        expired = True
    if expired:
        raise GoogleSignInError("google_rejected")
    email = str(claims.get("email") or "").strip().lower()
    if not email or claims.get("email_verified") is not True:
        raise GoogleSignInError("unverified")
    domain = settings.google_allowed_domain
    # ``hd`` is only present for Google Workspace accounts, so a personal
    # gmail address renamed to look like the domain cannot pass.
    if claims.get("hd") != domain or not email.endswith(f"@{domain}"):
        raise GoogleSignInError("domain")
    return email


def sign_in_google_user(db: Session, email: str) -> User:
    """Find or create the account; new people start as readers."""
    user = db.scalar(select(User).where(User.email == email))
    if user is None:
        user = User(email=email, role=UserRole.READER)
        db.add(user)
    if is_owner(user):
        user.role = UserRole.ADMIN
    db.commit()
    db.refresh(user)
    return user
