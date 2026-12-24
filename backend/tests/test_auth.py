"""Google sign-in, the owner account, and the API/docs auth wall."""

from __future__ import annotations

from contextlib import ExitStack
from unittest.mock import patch
from urllib.parse import parse_qs, urlparse

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.auth import ensure_owner, google_email
from app.database import Base, get_db
from app.main import app
from app.models import User, UserRole
from tests.auth_helpers import (
    TEST_CLIENT_ID,
    google_claims,
    google_configured,
    sign_in,
    start_google,
)


def _make_client() -> tuple[TestClient, sessionmaker]:
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )
    Base.metadata.create_all(engine)
    testing_session = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)

    def override_get_db():
        db = testing_session()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    return TestClient(app), testing_session


def test_health_is_public() -> None:
    client, _sessions = _make_client()
    try:
        response = client.get("/api/health")
        assert response.status_code == 200
        assert response.json() == {"status": "ok"}
    finally:
        app.dependency_overrides.clear()


def test_protected_api_and_docs_require_login() -> None:
    client, _sessions = _make_client()
    try:
        status = client.get("/api/auth/status").json()
        assert status["authenticated"] is False
        assert status["email"] is None
        assert status["role"] is None

        assert client.get("/api/teams").status_code == 401
        assert client.get("/api/config").status_code == 401
        assert client.get("/api/settings").status_code == 401
        assert client.get("/docs").status_code == 401
        assert client.get("/redoc").status_code == 401
        assert client.get("/openapi.json").status_code == 401
    finally:
        app.dependency_overrides.clear()


def test_password_login_is_gone() -> None:
    client, _sessions = _make_client()
    try:
        payload = {"username": "admin", "password": "test-password"}
        assert client.post("/api/auth/setup", json=payload).status_code in {404, 405}
        assert client.post("/api/auth/login", json=payload).status_code in {404, 405}
    finally:
        app.dependency_overrides.clear()


def test_start_sends_the_browser_to_google_for_the_domain() -> None:
    client, _sessions = _make_client()
    try:
        with ExitStack() as stack:
            google_configured(stack)
            status = client.get("/api/auth/status").json()
            assert status["google_configured"] is True
            assert status["allowed_domain"] == "peoplebox.ai"

            response = client.get("/api/auth/google/start", follow_redirects=False)
            assert response.status_code == 303
            location = urlparse(response.headers["location"])
            assert location.netloc == "accounts.google.com"
            query = parse_qs(location.query)
            assert query["client_id"] == [TEST_CLIENT_ID]
            assert query["hd"] == ["peoplebox.ai"]
            assert query["redirect_uri"] == ["http://testserver/api/auth/google/callback"]
            assert query["state"][0] == client.cookies.get("ee_oauth_state")
    finally:
        app.dependency_overrides.clear()


def test_start_without_google_config_explains_on_the_login_page() -> None:
    client, _sessions = _make_client()
    try:
        assert client.get("/api/auth/status").json()["google_configured"] is False
        response = client.get("/api/auth/google/start", follow_redirects=False)
        assert response.headers["location"] == "/login?error=not_configured"
    finally:
        app.dependency_overrides.clear()


def test_anyone_on_the_domain_signs_in_as_a_reader() -> None:
    client, sessions = _make_client()
    try:
        response = sign_in(client, "Ada@PeopleBox.ai".lower())
        assert response.status_code == 303
        assert response.headers["location"] == "/cycles"
        assert "ee_session" in client.cookies

        status = client.get("/api/auth/status").json()
        assert status["authenticated"] is True
        assert status["email"] == "ada@peoplebox.ai"
        assert status["role"] == "reader"
        assert status["owner"] is False
        assert client.get("/api/teams").status_code == 200
        assert client.get("/api/users").status_code == 403

        # Signing in again reuses the account.
        client.post("/api/auth/logout")
        assert client.get("/api/teams").status_code == 401
        sign_in(client, "ada@peoplebox.ai")
        with sessions() as db:
            assert db.scalars(select(User)).all()[0].email == "ada@peoplebox.ai"
            assert len(db.scalars(select(User)).all()) == 1
    finally:
        app.dependency_overrides.clear()


def test_sign_in_is_refused_outside_the_domain_or_unverified() -> None:
    client, sessions = _make_client()
    try:
        cases = {
            "domain": google_claims("someone@gmail.com"),
            # A personal account cannot pass by having the domain in its address.
            "unverified": google_claims("ada@peoplebox.ai", email_verified=False),
        }
        for code, claims in cases.items():
            response = sign_in(client, "ada@peoplebox.ai", claims=claims)
            assert response.headers["location"] == f"/login?error={code}"
        no_workspace = google_claims("ada@peoplebox.ai", hd=None)
        assert sign_in(client, "ada@peoplebox.ai", claims=no_workspace).headers[
            "location"
        ] == "/login?error=domain"
        wrong_client = google_claims("ada@peoplebox.ai", aud="someone-else")
        assert sign_in(client, "ada@peoplebox.ai", claims=wrong_client).headers[
            "location"
        ] == "/login?error=google_rejected"
        assert "ee_session" not in client.cookies
        with sessions() as db:
            assert db.scalars(select(User)).all() == []
    finally:
        app.dependency_overrides.clear()


def test_callback_needs_the_state_from_this_browser() -> None:
    client, _sessions = _make_client()
    try:
        with ExitStack() as stack:
            google_configured(stack)
            stack.enter_context(
                patch(
                    "app.routers.auth.exchange_google_code",
                    return_value=google_claims("ada@peoplebox.ai"),
                )
            )
            start_google(client)
            forged = client.get(
                "/api/auth/google/callback?code=x&state=forged", follow_redirects=False
            )
            assert forged.headers["location"] == "/login?error=expired"
            cancelled = client.get(
                "/api/auth/google/callback?error=access_denied", follow_redirects=False
            )
            assert cancelled.headers["location"] == "/login?error=cancelled"
            assert "ee_session" not in client.cookies
    finally:
        app.dependency_overrides.clear()


def test_google_email_checks_issuer_and_expiry() -> None:
    with ExitStack() as stack:
        google_configured(stack)
        assert google_email(google_claims("ada@peoplebox.ai")) == "ada@peoplebox.ai"
        for bad in (
            google_claims("ada@peoplebox.ai", iss="https://evil.example"),
            google_claims("ada@peoplebox.ai", exp=1),
        ):
            try:
                google_email(bad)
            except Exception as error:  # noqa: BLE001 - asserting the type below
                assert getattr(error, "code", None) == "google_rejected"
            else:
                raise AssertionError("claims should have been refused")


def test_owner_is_admin_and_cannot_be_removed_or_demoted() -> None:
    client, sessions = _make_client()
    try:
        owner = "owner@peoplebox.ai"
        with ExitStack() as stack:
            google_configured(stack, owner_email=owner)
            with sessions() as db:
                ensure_owner(db)
                seeded = db.scalars(select(User)).one()
                assert seeded.email == owner
                assert seeded.role == UserRole.ADMIN

            sign_in(client, owner, owner=True)
            me = client.get("/api/auth/me").json()
            assert me["owner"] is True
            assert me["role"] == "admin"

            # Even if the stored role were changed, the owner stays admin.
            with sessions() as db:
                db.scalars(select(User)).one().role = UserRole.READER
                db.commit()
            assert client.get("/api/users").status_code == 200

            # Another admin, promoted by the owner after their first sign-in.
            client.post("/api/auth/logout")
            sign_in(client, "bo@peoplebox.ai")
            client.post("/api/auth/logout")
            sign_in(client, owner, owner=True)
            bo = {row["email"]: row for row in client.get("/api/users").json()}["bo@peoplebox.ai"]
            assert client.patch(f"/api/users/{bo['id']}", json={"role": "admin"}).status_code == 200
            client.post("/api/auth/logout")
            sign_in(client, "bo@peoplebox.ai")
            assert client.get("/api/auth/me").json()["role"] == "admin"

            listed = {row["email"]: row for row in client.get("/api/users").json()}
            assert listed[owner]["owner"] is True
            owner_id = listed[owner]["id"]
            assert client.delete(f"/api/users/{owner_id}").status_code == 400
            demote = client.patch(f"/api/users/{owner_id}", json={"role": "reader"})
            assert demote.status_code == 400
    finally:
        app.dependency_overrides.clear()
