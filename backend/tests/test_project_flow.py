"""Tests for delivery-flow stages and metrics (M1–M7)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base, get_db
from app.main import app
from app.models import AppSettings, Project, ProjectStatus, ProjectStatusChange, Team
from app.project_flow import compute_project_flow
from app.project_history import status_changes
from app.project_stages import (
    StageMap,
    match_stage_statuses,
    normalise_status_name,
)
from app.projects import compute_team_project_costs
from app.sync import sync_team_projects
from tests.auth_helpers import authenticate

T0 = datetime(2026, 12, 1, tzinfo=UTC)

STATUS_NAMES = {
    "s-backlog": "Backlog",
    "s-uc": "Under Consideration",
    "s-pd": "With Product & Design",
    "s-drafted": "PRD Drafted",
    "s-complete": "PRD Complete",
    "s-plan": "Engineering Planning",
    "s-dev": "Dev In Progress",
    "s-rqa": "Ready For QA",
    "s-qa": "QA In Progress",
    "s-uat": "Ready for UAT",
    "s-release": "Release In Progress",
    "s-done": "Completed",
    "s-paused": "Paused",
    "s-inter": "Intermittent Progress",
    "s-old": "Under Consideration (Old)",
}


def _statuses() -> list[ProjectStatus]:
    return [
        ProjectStatus(linear_id=status_id, name=name, position=index)
        for index, (status_id, name) in enumerate(STATUS_NAMES.items())
    ]


STAGES = StageMap(match_stage_statuses(_statuses()))


def _day(days: float) -> datetime:
    return T0 + timedelta(days=days)


def _change(at: float, from_id: str | None, to_id: str | None) -> ProjectStatusChange:
    return ProjectStatusChange(
        changed_at=_day(at),
        from_status_id=from_id,
        from_status_name=STATUS_NAMES.get(from_id or "", from_id),
        to_status_id=to_id,
        to_status_name=STATUS_NAMES.get(to_id or "", to_id),
    )


def _flow(changes, *, status_id, now=10.0, created=0.0, completed_at=None):
    return compute_project_flow(
        changes,
        status_id=status_id,
        status_name=STATUS_NAMES.get(status_id, status_id),
        created_at=_day(created) if created is not None else None,
        completed_at=completed_at,
        now=_day(now),
        stages=STAGES,
    )


def _stage_days(flow) -> dict[str, tuple[float, int]]:
    return {item.stage: (round(item.days, 6), item.visits) for item in flow.stages}


def test_stage_names_match_case_and_ampersand() -> None:
    assert normalise_status_name("With Product & Design") == normalise_status_name(
        " with product  and design "
    )
    assert STAGES.status_of("with_product_design") == "s-pd"
    assert STAGES.status_of("ready_for_qa") == "s-rqa"
    assert STAGES.status_of("intermittent") == "s-inter"
    assert STAGES.status_of("scoped_for_sprint") is None
    # "(Old)" statuses are not part of the pipeline.
    assert STAGES.stage_of("s-old") is None


def test_saved_stage_choice_wins_while_status_exists() -> None:
    resolved = match_stage_statuses(_statuses(), {"under_consideration": "s-old"})
    assert resolved["under_consideration"] == "s-old"
    gone = match_stage_statuses(_statuses(), {"under_consideration": "s-deleted"})
    assert gone["under_consideration"] == "s-uc"


def test_tracked_statuses_start_at_prd_drafted() -> None:
    tracked = STAGES.tracked_status_ids()
    assert {"s-drafted", "s-done", "s-paused", "s-inter", "s-release"} <= tracked
    assert not {"s-backlog", "s-uc", "s-pd", "s-old"} & tracked
    assert "s-done" not in STAGES.open_tracked_status_ids()


def test_status_changes_parse_linear_history_entries() -> None:
    entries = {
        "entries": [
            {"at": 1791782993333, "type": "milestone_completion"},
            {
                "at": 1791782817695,
                "type": "status",
                "fromStatus": {"id": "a", "name": "Backlog", "type": "backlog"},
                "toStatus": {"id": "b", "name": "Planned", "type": "planned"},
            },
            {"type": "status", "toStatus": {"id": "c"}},
        ]
    }
    changes = status_changes(entries)
    assert len(changes) == 1
    assert changes[0].from_status is not None and changes[0].from_status.id == "a"
    assert changes[0].to_status is not None and changes[0].to_status.name == "Planned"
    assert changes[0].changed_at == datetime.fromtimestamp(1791782817.695, UTC)


def test_stage_time_adds_up_every_visit() -> None:
    flow = _flow(
        [
            _change(1, "s-uc", "s-drafted"),
            _change(3, "s-drafted", "s-complete"),
            _change(4, "s-complete", "s-drafted"),
            _change(6, "s-drafted", "s-complete"),
            _change(9, "s-complete", "s-plan"),
        ],
        status_id="s-plan",
    )
    days = _stage_days(flow)
    assert days["prd_drafted"] == (4.0, 2)
    assert days["prd_complete"] == (4.0, 2)
    assert days["engineering_planning"] == (1.0, 1)
    planning = next(item for item in flow.stages if item.stage == "engineering_planning")
    assert planning.ongoing is True
    assert flow.current_stage == "engineering_planning"
    assert flow.current_since == _day(9)


def test_uat_loop_counts_moves_back_and_into_paused_or_intermittent() -> None:
    flow = _flow(
        [
            _change(1, "s-dev", "s-uat"),
            _change(2, "s-uat", "s-dev"),
            _change(3, "s-dev", "s-uat"),
            _change(4, "s-uat", "s-paused"),
            _change(5, "s-paused", "s-uat"),
            _change(6, "s-uat", "s-inter"),
            _change(7, "s-inter", "s-uat"),
            _change(8, "s-uat", "s-release"),
            _change(9, "s-release", "s-done"),
        ],
        status_id="s-done",
    )
    assert flow.uat_loops == 3
    assert _stage_days(flow)["ready_for_uat"] == (4.0, 4)


def test_lead_time_runs_from_under_consideration_to_last_completion() -> None:
    flow = _flow(
        [
            _change(1, "s-backlog", "s-uc"),
            _change(2, "s-uc", "s-dev"),
            _change(4, "s-dev", "s-paused"),
            _change(6, "s-paused", "s-dev"),
            _change(7, "s-dev", "s-done"),
            _change(8, "s-done", "s-dev"),
            _change(9, "s-dev", "s-done"),
        ],
        status_id="s-done",
        now=20,
    )
    assert flow.lead_started_at == _day(1)
    assert flow.lead_ended_at == _day(9)
    assert flow.lead_ongoing is False
    assert flow.lead_days == pytest.approx(8.0)
    assert flow.passive_days == pytest.approx(2.0)
    assert flow.active_days == pytest.approx(6.0)


def test_lead_time_starts_at_creation_when_created_past_backlog() -> None:
    flow = _flow(
        [_change(2, "s-drafted", "s-complete")],
        status_id="s-complete",
        created=0.5,
        now=5,
    )
    assert flow.lead_started_at == _day(0.5)
    assert flow.lead_ongoing is True
    assert flow.lead_days == pytest.approx(4.5)
    assert _stage_days(flow)["prd_drafted"] == (1.5, 1)


def test_lead_time_starts_when_backlog_is_left_without_under_consideration() -> None:
    flow = _flow(
        [
            _change(2, "s-backlog", "s-drafted"),
            _change(3, "s-drafted", "s-inter"),
        ],
        status_id="s-inter",
        now=6,
    )
    assert flow.lead_started_at == _day(2)
    assert flow.lead_days == pytest.approx(4.0)
    assert flow.passive_days == pytest.approx(3.0)
    assert flow.active_days == pytest.approx(1.0)


def test_legacy_statuses_stay_in_segments_without_a_stage() -> None:
    flow = _flow(
        [
            _change(1, "s-backlog", "legacy-ip"),
            _change(3, "legacy-ip", "legacy-ip"),
            _change(4, "legacy-ip", "s-drafted"),
        ],
        status_id="s-drafted",
        now=5,
    )
    names = [(segment.status_name, segment.stage) for segment in flow.segments]
    assert names == [
        ("Backlog", "backlog"),
        ("legacy-ip", None),
        ("PRD Drafted", "prd_drafted"),
    ]
    assert flow.segments[1].days == pytest.approx(3.0)
    # Legacy time counts as active lead time.
    assert flow.active_days == pytest.approx(4.0)


def test_no_history_counts_current_status_since_creation() -> None:
    flow = _flow([], status_id="s-drafted", created=2, now=5)
    assert _stage_days(flow)["prd_drafted"] == (3.0, 1)
    assert flow.lead_started_at == _day(2)


# --- sync + API -------------------------------------------------------------


def _session() -> Session:
    engine = create_engine("sqlite://", future=True)
    Base.metadata.create_all(engine)
    return Session(engine)


def _history(*events: dict) -> dict:
    return {
        "nodes": [{"id": "h1", "createdAt": "2026-12-01T00:00:00Z", "entries": list(events)}],
        "pageInfo": {"hasNextPage": False, "endCursor": None},
    }


def _status_event(at: datetime, from_id: str, to_id: str) -> dict:
    return {
        "type": "status",
        "at": int(at.timestamp() * 1000),
        "fromStatus": {"id": from_id, "name": STATUS_NAMES[from_id]},
        "toStatus": {"id": to_id, "name": STATUS_NAMES[to_id]},
    }


class _Client:
    def __init__(self, projects: list[dict]) -> None:
        self._projects = projects

    def project_statuses(self) -> list[dict]:
        return [
            {"id": status_id, "name": name, "position": index}
            for index, (status_id, name) in enumerate(STATUS_NAMES.items())
        ]

    def team_project_summaries(self, team_id: str) -> list[dict]:
        return [{k: v for k, v in p.items() if k != "history"} for p in self._projects]

    def team_projects(self, team_id: str, status_ids=()) -> list[dict]:
        return [p for p in self._projects if p["status"]["id"] in set(status_ids)]

    def team_project_issues(self, team_id: str, status_ids=()) -> list[dict]:
        return []

    def project_issues(self, project_id: str) -> list[dict]:
        return []

    def project_history(self, project_id: str, after: str | None = None) -> dict:
        return {"nodes": [], "pageInfo": {"hasNextPage": False, "endCursor": None}}


def test_sync_stores_status_changes_and_projects_return_flow() -> None:
    with _session() as db:
        team = Team(linear_id="t1", key="TM", name="TM")
        db.add(team)
        db.commit()
        client = _Client(
            [
                {
                    "id": "p1",
                    "name": "Flow",
                    "createdAt": _day(0).isoformat(),
                    "status": {"id": "s-uat", "name": "Ready for UAT", "type": "started"},
                    "history": _history(
                        _status_event(_day(1), "s-backlog", "s-uc"),
                        _status_event(_day(2), "s-uc", "s-drafted"),
                        _status_event(_day(4), "s-drafted", "s-uat"),
                    ),
                },
                {
                    "id": "p2",
                    "name": "Idea",
                    "createdAt": _day(0).isoformat(),
                    "status": {"id": "s-backlog", "name": "Backlog", "type": "backlog"},
                },
            ]
        )
        sync_team_projects(db, client, team)
        stored = db.scalars(
            select(ProjectStatusChange.to_status_id).order_by(ProjectStatusChange.changed_at)
        ).all()
        assert list(stored) == ["s-uc", "s-drafted", "s-uat"]

        views = {
            view.name: view for view in compute_team_project_costs(db, team, now=_day(6))
        }
        flow = views["Flow"].flow
        assert flow is not None
        assert flow.current_stage == "ready_for_uat"
        assert {item.stage: item.days for item in flow.stages}["prd_drafted"] == 2.0
        assert flow.lead_started_at == _day(1)
        assert flow.lead_days == pytest.approx(5.0)
        assert views["Idea"].flow is None


@pytest.fixture
def api_client():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )

    Base.metadata.create_all(engine)
    testing_session = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)

    def _get_db():
        db = testing_session()
        try:
            yield db
        finally:
            db.close()

    with testing_session() as db:
        db.add_all(_statuses())
        db.commit()
    app.dependency_overrides[get_db] = _get_db
    try:
        client = TestClient(app)
        authenticate(client)
        yield client, testing_session
    finally:
        app.dependency_overrides.clear()


def test_project_stage_settings_round_trip(api_client) -> None:
    client, testing_session = api_client
    response = client.get("/api/settings/project-stages")
    assert response.status_code == 200
    body = response.json()
    stages = {stage["key"]: stage for stage in body["stages"]}
    assert stages["prd_complete"]["status_id"] == "s-complete"
    assert stages["prd_complete"]["matched_by"] == "name"
    assert stages["prd_complete"]["metric"] == "engineering_waitlist"
    assert stages["prd_complete"]["waitlist"] is True
    assert stages["paused"]["passive"] is True
    assert len(body["statuses"]) == len(STATUS_NAMES)

    saved = client.put(
        "/api/settings/project-stages",
        json={"stages": {"under_consideration": "s-old"}},
    )
    assert saved.status_code == 200
    saved_stages = {stage["key"]: stage for stage in saved.json()["stages"]}
    assert saved_stages["under_consideration"]["status_id"] == "s-old"
    assert saved_stages["under_consideration"]["matched_by"] == "saved"
    with testing_session() as db:
        row = db.get(AppSettings, 1)
        assert row is not None
        assert row.project_stage_statuses == {"under_consideration": "s-old"}

    reset = client.put(
        "/api/settings/project-stages",
        json={"stages": {"under_consideration": None}},
    )
    reset_stages = {stage["key"]: stage for stage in reset.json()["stages"]}
    assert reset_stages["under_consideration"]["status_id"] == "s-uc"

    bad = client.put("/api/settings/project-stages", json={"stages": {"nope": "s-uc"}})
    assert bad.status_code == 400
    unknown = client.put(
        "/api/settings/project-stages", json={"stages": {"backlog": "missing"}}
    )
    assert unknown.status_code == 400
    taken = client.put(
        "/api/settings/project-stages",
        json={"stages": {"release_in_progress": stages["completed"]["status_id"]}},
    )
    assert taken.status_code == 400
    assert "Completed" in taken.json()["detail"]


def test_projects_endpoint_includes_flow(api_client) -> None:
    client, testing_session = api_client
    with testing_session() as db:
        team = Team(linear_id="t1", key="TM", name="TM")
        db.add(team)
        db.flush()
        project = Project(
            team_id=team.id,
            linear_id="p1",
            name="Flow",
            status_id="s-complete",
            status_name="PRD Complete",
            linear_created_at=datetime(2026, 12, 1, tzinfo=UTC),
            history_synced_at=datetime(2026, 12, 2, tzinfo=UTC),
        )
        db.add(project)
        db.flush()
        db.add(
            ProjectStatusChange(
                team_id=team.id,
                project_id=project.id,
                linear_id="h1:0",
                changed_at=datetime(2026, 12, 2, tzinfo=UTC),
                from_status_id="s-drafted",
                from_status_name="PRD Drafted",
                to_status_id="s-complete",
                to_status_name="PRD Complete",
            )
        )
        db.commit()
        team_id = team.id

    response = client.get(f"/api/teams/{team_id}/projects")
    assert response.status_code == 200
    assert response.json()[0]["stage"] == "prd_complete"
    flow = response.json()[0]["flow"]
    assert flow["current_stage"] == "prd_complete"
    assert [segment["stage"] for segment in flow["segments"]] == [
        "prd_drafted",
        "prd_complete",
    ]
    assert flow["stages"][0] == {
        "stage": "prd_drafted",
        "days": 1.0,
        "visits": 1,
        "ongoing": False,
    }
