"""Google sign-in, the current session, and sign-out."""

from __future__ import annotations

import hmac
import secrets
from urllib.parse import urlencode

from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import RedirectResponse
from sqlalchemy.orm import Session

from ..auth import (
    GOOGLE_AUTH_URL,
    STATE_COOKIE,
    STATE_MAX_AGE,
    GoogleSignInError,
    clear_session_cookie,
    exchange_google_code,
    google_configured,
    google_email,
    google_redirect_uri,
    require_user,
    set_session_cookie,
    sign_in_google_user,
    user_from_request,
    user_to_out,
)
from ..config import settings
from ..database import get_db
from ..models import User
from ..schemas import AuthStatusOut, UserOut

router = APIRouter(prefix="/auth", tags=["auth"])

AFTER_SIGN_IN = "/cycles"


def _back_to_login(code: str) -> RedirectResponse:
    response = RedirectResponse(f"/login?error={code}", status_code=303)
    response.delete_cookie(STATE_COOKIE, path="/")
    return response


@router.get("/status", response_model=AuthStatusOut)
def auth_status(request: Request, db: Session = Depends(get_db)) -> AuthStatusOut:
    user = user_from_request(request, db)
    out = user_to_out(user) if user else None
    return AuthStatusOut(
        authenticated=user is not None,
        google_configured=google_configured(),
        allowed_domain=settings.google_allowed_domain,
        email=out.email if out else None,
        role=out.role if out else None,
        owner=out.owner if out else False,
    )


@router.get("/google/start")
def google_start(request: Request) -> RedirectResponse:
    """Send the browser to Google's account picker, limited to the allowed domain."""
    if not google_configured():
        return _back_to_login("not_configured")
    state = secrets.token_urlsafe(32)
    query = urlencode(
        {
            "client_id": settings.google_client_id,
            "redirect_uri": google_redirect_uri(request),
            "response_type": "code",
            "scope": "openid email profile",
            "state": state,
            "hd": settings.google_allowed_domain,
            "prompt": "select_account",
        }
    )
    response = RedirectResponse(f"{GOOGLE_AUTH_URL}?{query}", status_code=303)
    # Ties the callback to this browser, so a forged callback cannot sign
    # someone in to another person's account.
    response.set_cookie(
        STATE_COOKIE,
        state,
        max_age=STATE_MAX_AGE,
        httponly=True,
        samesite="lax",
        path="/",
        secure=settings.session_secure,
    )
    return response


@router.get("/google/callback")
def google_callback(
    request: Request,
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
    db: Session = Depends(get_db),
) -> RedirectResponse:
    """Google sends the browser back here; sign the person in or explain why not."""
    if error:
        return _back_to_login("cancelled" if error == "access_denied" else "google_rejected")
    expected = request.cookies.get(STATE_COOKIE)
    if not code or not state or not expected or not hmac.compare_digest(state, expected):
        return _back_to_login("expired")
    try:
        claims = exchange_google_code(code, google_redirect_uri(request))
        email = google_email(claims)
    except GoogleSignInError as failure:
        return _back_to_login(failure.code)
    user = sign_in_google_user(db, email)
    response = RedirectResponse(AFTER_SIGN_IN, status_code=303)
    response.delete_cookie(STATE_COOKIE, path="/")
    set_session_cookie(response, user.id)
    return response


@router.post("/logout", status_code=204)
def logout(response: Response) -> None:
    clear_session_cookie(response)


@router.get("/me", response_model=UserOut)
def me(user: User = Depends(require_user)) -> UserOut:
    return user_to_out(user)
