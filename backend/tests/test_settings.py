"""Settings API: partial updates, adhoc label normalisation and access."""

from __future__ import annotations

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.app_settings import DEFAULT_ADHOC_LABELS, get_app_settings, normalise_labels
from app.database import Base, get_db
from app.main import app
from app.models import AppSettings
from tests.auth_helpers import authenticate


def _make_client():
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
    client = TestClient(app)
    authenticate(client)
    return client, testing_session


def test_defaults_without_a_settings_row() -> None:
    client, _sessions = _make_client()
    try:
        response = client.get("/api/settings")
        assert response.status_code == 200
        assert response.json() == {
            "timezone": "UTC",
            "day_cutoff_hour": 19,
            "adhoc_labels": ["Adhoc"],
        }
    finally:
        app.dependency_overrides.clear()


def test_partial_update_keeps_omitted_fields() -> None:
    client, sessions = _make_client()
    try:
        full = client.put(
            "/api/settings",
            json={"timezone": "Asia/Kolkata", "day_cutoff_hour": 18},
        )
        assert full.status_code == 200, full.text
        assert full.json()["adhoc_labels"] == ["Adhoc"]

        labels = client.put("/api/settings", json={"adhoc_labels": ["Interrupt"]})
        assert labels.status_code == 200, labels.text
        assert labels.json() == {
            "timezone": "Asia/Kolkata",
            "day_cutoff_hour": 18,
            "adhoc_labels": ["Interrupt"],
        }

        cutoff = client.put("/api/settings", json={"day_cutoff_hour": 20})
        assert cutoff.json() == {
            "timezone": "Asia/Kolkata",
            "day_cutoff_hour": 20,
            "adhoc_labels": ["Interrupt"],
        }
        assert client.get("/api/settings").json() == cutoff.json()

        with sessions() as db:
            row = db.get(AppSettings, 1)
            assert row is not None
            assert row.adhoc_labels == ["Interrupt"]
    finally:
        app.dependency_overrides.clear()


def test_labels_only_update_creates_row_with_defaults() -> None:
    client, _sessions = _make_client()
    try:
        response = client.put("/api/settings", json={"adhoc_labels": ["Adhoc", "Fire"]})
        assert response.status_code == 200, response.text
        assert response.json() == {
            "timezone": "UTC",
            "day_cutoff_hour": 19,
            "adhoc_labels": ["Adhoc", "Fire"],
        }
    finally:
        app.dependency_overrides.clear()


def test_adhoc_labels_are_normalised() -> None:
    client, _sessions = _make_client()
    try:
        response = client.put(
            "/api/settings",
            json={"adhoc_labels": ["  Adhoc ", "", "adhoc", "Interrupt", "INTERRUPT", "  "]},
        )
        assert response.status_code == 200, response.text
        assert response.json()["adhoc_labels"] == ["Adhoc", "Interrupt"]
    finally:
        app.dependency_overrides.clear()


def test_empty_adhoc_labels_are_rejected() -> None:
    client, _sessions = _make_client()
    try:
        client.put("/api/settings", json={"adhoc_labels": ["Interrupt"]})
        for labels in ([], ["", "   "]):
            response = client.put("/api/settings", json={"adhoc_labels": labels})
            assert response.status_code == 400
            assert response.json()["detail"] == "At least one adhoc label is required."
        # Nothing was changed by the rejected requests.
        assert client.get("/api/settings").json()["adhoc_labels"] == ["Interrupt"]
    finally:
        app.dependency_overrides.clear()


def test_invalid_timezone_and_cutoff_are_rejected() -> None:
    client, _sessions = _make_client()
    try:
        bad_zone = client.put("/api/settings", json={"timezone": "Mars/Olympus"})
        assert bad_zone.status_code == 400
        assert client.put("/api/settings", json={"day_cutoff_hour": 24}).status_code == 422
        assert client.get("/api/settings").json()["timezone"] == "UTC"
    finally:
        app.dependency_overrides.clear()


def test_only_admins_can_update_settings() -> None:
    client, _sessions = _make_client()
    try:
        created = client.post(
            "/api/users",
            json={"username": "reader", "password": "reader-password", "role": "reader"},
        )
        assert created.status_code == 201, created.text
        client.post("/api/auth/logout")
        login = client.post(
            "/api/auth/login",
            json={"username": "reader", "password": "reader-password"},
        )
        assert login.status_code == 200

        assert client.get("/api/settings").status_code == 200
        response = client.put("/api/settings", json={"adhoc_labels": ["Interrupt"]})
        assert response.status_code == 403
        assert client.get("/api/settings").json()["adhoc_labels"] == ["Adhoc"]
    finally:
        app.dependency_overrides.clear()


def test_stored_empty_or_null_labels_fall_back_to_default() -> None:
    _client, sessions = _make_client()
    try:
        with sessions() as db:
            db.add(AppSettings(id=1, timezone="UTC", day_cutoff_hour=19, adhoc_labels=None))
            db.commit()
            assert get_app_settings(db).adhoc_labels == DEFAULT_ADHOC_LABELS
            row = db.get(AppSettings, 1)
            assert row is not None
            row.adhoc_labels = ["  "]
            db.commit()
            assert get_app_settings(db).adhoc_labels == DEFAULT_ADHOC_LABELS
    finally:
        app.dependency_overrides.clear()


def test_normalise_labels() -> None:
    assert normalise_labels(None) == []
    assert normalise_labels([" Adhoc", "ADHOC", "", 3, "Fire "]) == ["Adhoc", "Fire"]
