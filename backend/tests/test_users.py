"""App user management and ADMIN / MANAGER / READER access."""

from __future__ import annotations

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base, get_db
from app.main import app
from tests.auth_helpers import TEST_EMAIL, authenticate, sign_in


def _make_client() -> TestClient:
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
    return TestClient(app)


def _login_as_reader(client: TestClient) -> None:
    client.post("/api/auth/logout")
    sign_in(client, "reader@peoplebox.ai")


def _signed_up(client: TestClient, email: str) -> int:
    """Sign ``email`` in once (as a reader), then return to the admin session."""
    client.post("/api/auth/logout")
    assert sign_in(client, email).status_code == 303
    client.post("/api/auth/logout")
    sign_in(client, TEST_EMAIL)
    listed = {row["email"]: row for row in client.get("/api/users").json()}
    return listed[email.lower()]["id"]


def _login_with_role(client: TestClient, *, email: str, role: str) -> int:
    user_id = _signed_up(client, email)
    assert client.patch(f"/api/users/{user_id}", json={"role": role}).status_code == 200
    client.post("/api/auth/logout")
    assert sign_in(client, email).status_code == 303
    return user_id


def test_admin_can_list_update_and_delete_users() -> None:
    client = _make_client()
    try:
        authenticate(client)
        user_id = _signed_up(client, "Pat@peoplebox.ai")

        listed = client.get("/api/users")
        assert listed.status_code == 200
        rows = {row["email"]: row for row in listed.json()}
        assert set(rows) == {TEST_EMAIL, "pat@peoplebox.ai"}
        assert rows["pat@peoplebox.ai"]["role"] == "reader"

        promoted = client.patch(f"/api/users/{user_id}", json={"role": "admin"})
        assert promoted.status_code == 200
        assert promoted.json()["role"] == "admin"

        deleted = client.delete(f"/api/users/{user_id}")
        assert deleted.status_code == 204
        remaining = {row["email"] for row in client.get("/api/users").json()}
        assert remaining == {TEST_EMAIL}
    finally:
        app.dependency_overrides.clear()


def test_users_cannot_be_added_by_hand() -> None:
    client = _make_client()
    try:
        authenticate(client)
        response = client.post("/api/users", json={"email": "pat@peoplebox.ai", "role": "admin"})
        assert response.status_code == 405
        assert {row["email"] for row in client.get("/api/users").json()} == {TEST_EMAIL}
    finally:
        app.dependency_overrides.clear()


def test_cannot_delete_self_or_last_admin() -> None:
    client = _make_client()
    try:
        authenticate(client)
        admin_id = client.get("/api/auth/me").json()["id"]
        assert client.delete(f"/api/users/{admin_id}").status_code == 400
        demote = client.patch(f"/api/users/{admin_id}", json={"role": "reader"})
        assert demote.status_code == 400
    finally:
        app.dependency_overrides.clear()


def test_reader_cannot_access_settings() -> None:
    client = _make_client()
    try:
        authenticate(client)
        _login_as_reader(client)

        status = client.get("/api/auth/status")
        assert status.json()["role"] == "reader"

        assert client.get("/api/teams").status_code == 200
        assert client.get("/api/settings").status_code == 200
        assert client.get("/api/users").status_code == 403
        assert client.get("/api/config").status_code == 403
        assert client.put(
            "/api/settings",
            json={"timezone": "UTC", "day_cutoff_hour": 19},
        ).status_code == 403
        assert client.post("/api/teams/import").status_code == 403
        assert client.post("/api/teams/1/refresh").status_code == 403
        assert client.post("/api/teams/1/projects/refresh").status_code == 403
        assert client.patch("/api/users/1", json={"role": "admin"}).status_code == 403
    finally:
        app.dependency_overrides.clear()


def test_manager_can_refresh_but_not_access_settings() -> None:
    client = _make_client()
    try:
        authenticate(client)
        _login_with_role(client, email="manager@peoplebox.ai", role="manager")

        status = client.get("/api/auth/status")
        assert status.json()["role"] == "manager"

        # Manager is otherwise a reader: no settings, no user management.
        assert client.get("/api/users").status_code == 403
        assert client.get("/api/config").status_code == 403
        assert client.post("/api/teams/import").status_code == 403

        # Refreshes pass the permission gate. There is no team/Linear config
        # here, so they fail with 400/404 — never 403.
        assert client.post("/api/teams/1/refresh").status_code != 403
        assert client.post("/api/teams/1/projects/refresh").status_code != 403
    finally:
        app.dependency_overrides.clear()


def test_manager_role_round_trips_through_user_api() -> None:
    client = _make_client()
    try:
        authenticate(client)
        user_id = _login_with_role(client, email="mgr@peoplebox.ai", role="manager")
        assert client.get("/api/auth/me").json()["role"] == "manager"

        # Sign back in as the admin to demote the manager to reader.
        client.post("/api/auth/logout")
        sign_in(client, TEST_EMAIL)
        updated = client.patch(f"/api/users/{user_id}", json={"role": "reader"})
        assert updated.status_code == 200
        assert updated.json()["role"] == "reader"
    finally:
        app.dependency_overrides.clear()
