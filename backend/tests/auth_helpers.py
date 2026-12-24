"""Shared TestClient helpers that satisfy the login wall.

Sign-in goes through the real Google routes; only the call to Google's token
endpoint is replaced, by claims for the chosen email.
"""

from __future__ import annotations

import time
from contextlib import ExitStack
from unittest.mock import patch
from urllib.parse import parse_qs, urlparse

from fastapi.testclient import TestClient

from app.config import settings

TEST_EMAIL = "admin@peoplebox.ai"
TEST_CLIENT_ID = "test-client.apps.googleusercontent.com"


def google_claims(email: str, **overrides: object) -> dict:
    claims: dict = {
        "iss": "https://accounts.google.com",
        "aud": TEST_CLIENT_ID,
        "exp": int(time.time()) + 600,
        "email": email,
        "email_verified": True,
        "hd": email.split("@", 1)[1],
    }
    claims.update(overrides)
    return claims


def google_configured(stack: ExitStack, *, owner_email: str = "") -> None:
    """Configure Google sign-in (and optionally an owner) for the duration of ``stack``."""
    stack.enter_context(patch.object(settings, "google_client_id", TEST_CLIENT_ID))
    stack.enter_context(patch.object(settings, "google_client_secret", "test-secret"))
    stack.enter_context(patch.object(settings, "google_allowed_domain", "peoplebox.ai"))
    stack.enter_context(patch.object(settings, "owner_email", owner_email))


def start_google(client: TestClient) -> str:
    """Begin sign-in; returns the state Google would hand back."""
    response = client.get("/api/auth/google/start", follow_redirects=False)
    assert response.status_code == 303, response.text
    query = parse_qs(urlparse(response.headers["location"]).query)
    return query["state"][0]


def sign_in(client: TestClient, email: str, *, claims: dict | None = None, owner: bool = False):
    """Run the Google flow as ``email``; returns the callback response."""
    with ExitStack() as stack:
        google_configured(stack, owner_email=email if owner else "")
        # The routes import the helper by name, so patch it where they use it.
        stack.enter_context(
            patch(
                "app.routers.auth.exchange_google_code",
                return_value=claims or google_claims(email),
            )
        )
        state = start_google(client)
        return client.get(
            f"/api/auth/google/callback?code=test-code&state={state}", follow_redirects=False
        )


def authenticate(client: TestClient) -> TestClient:
    """Sign in as an admin so API tests can call protected routes.

    The account signs in once as the owner, which stores the admin role; after
    that it is an ordinary admin (no owner is configured outside this call).
    """
    response = sign_in(client, TEST_EMAIL, owner=True)
    assert response.status_code == 303, response.text
    assert response.headers["location"] == "/cycles"
    return client
