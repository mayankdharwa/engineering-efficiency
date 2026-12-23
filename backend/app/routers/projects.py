"""Project listing, cost totals, and per-team project refresh."""

from __future__ import annotations

from dataclasses import asdict

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from ..auth import require_refresher
from ..database import get_db
from ..models import Project, SyncKind, SyncStatus
from ..projects import compute_team_project_costs
from ..schemas import ProjectOut, ProjectRefreshResult, ProjectUpdateIn
from ..sync import client_from_config, record_sync_run, sync_project, sync_team_projects
from .deps import get_team_or_404
from .teams import _tracked_sync_run

router = APIRouter(prefix="/teams", tags=["projects"])

COMPLETED_WITHIN_MONTHS = frozenset({1, 3, 6, 12})


def _project_view(db: Session, team, project_id: int) -> ProjectOut:
    view = next(
        (item for item in compute_team_project_costs(db, team) if item.id == project_id),
        None,
    )
    if view is None:
        raise HTTPException(status_code=404, detail=f"Project {project_id} not found.")
    return ProjectOut(**asdict(view))


@router.get("/{team_id}/projects", response_model=list[ProjectOut])
def list_projects(
    team_id: int,
    completed_within_months: int = Query(default=1),
    db: Session = Depends(get_db),
) -> list[ProjectOut]:
    """Projects stored for a team, with point totals and man-day cost.

    Projects completed before ``completed_within_months`` calendar months ago
    are omitted, and their issues are not loaded. One month is the default.
    """
    if completed_within_months not in COMPLETED_WITHIN_MONTHS:
        raise HTTPException(
            status_code=422,
            detail="completed_within_months must be 1, 3, 6, or 12",
        )
    team = get_team_or_404(db, team_id)
    return [
        ProjectOut(**asdict(view))
        for view in compute_team_project_costs(
            db, team, completed_within_months=completed_within_months
        )
    ]


@router.patch("/{team_id}/projects/{project_id}", response_model=ProjectOut)
def update_project(
    team_id: int,
    project_id: int,
    payload: ProjectUpdateIn,
    db: Session = Depends(get_db),
) -> ProjectOut:
    """Update local project fields that Linear refresh must not overwrite."""
    team = get_team_or_404(db, team_id)
    project = db.get(Project, project_id)
    if project is None or project.team_id != team.id:
        raise HTTPException(status_code=404, detail=f"Project {project_id} not found.")
    project.excluded = payload.excluded
    db.commit()
    return _project_view(db, team, project_id)


@router.post(
    "/{team_id}/projects/refresh",
    response_model=ProjectRefreshResult,
    dependencies=[Depends(require_refresher)],
)
def refresh_projects(team_id: int, db: Session = Depends(get_db)) -> ProjectRefreshResult:
    """Download the team's Linear projects and their issues."""
    team = get_team_or_404(db, team_id)
    with _tracked_sync_run(db, SyncKind.PROJECTS, team_id=team.id) as run:
        with client_from_config(db) as client:
            summary = sync_team_projects(db, client, team)
        message = (
            f"Synced {summary.projects_synced} project(s) and "
            f"{summary.issues_synced} issue(s)."
        )
        if summary.projects_skipped:
            message += (
                f" Left {summary.projects_skipped} project(s) before PRD Drafted "
                "or already completed unchanged."
            )
        record_sync_run(
            db,
            kind=SyncKind.PROJECTS,
            status=SyncStatus.SUCCESS,
            team_id=team.id,
            message=message,
            issues_synced=summary.issues_synced,
            run=run,
        )
    return ProjectRefreshResult(
        team_id=team.id,
        status="success",
        projects_synced=summary.projects_synced,
        issues_synced=summary.issues_synced,
        projects_skipped=summary.projects_skipped,
        message=message,
    )


@router.post(
    "/{team_id}/projects/{project_id}/refresh",
    response_model=ProjectRefreshResult,
    dependencies=[Depends(require_refresher)],
)
def refresh_project(
    team_id: int, project_id: int, db: Session = Depends(get_db)
) -> ProjectRefreshResult:
    """Download one project, including one that team refresh leaves completed."""
    team = get_team_or_404(db, team_id)
    project = db.get(Project, project_id)
    if project is None or project.team_id != team.id:
        raise HTTPException(status_code=404, detail=f"Project {project_id} not found.")
    name = project.name
    with _tracked_sync_run(db, SyncKind.PROJECTS, team_id=team.id) as run:
        with client_from_config(db) as client:
            summary = sync_project(db, client, team, project)
        if summary.removed:
            message = f"Removed {name}; it is archived in Linear."
        else:
            message = f"Synced {name} ({summary.issues_synced} issue(s))."
        record_sync_run(
            db,
            kind=SyncKind.PROJECTS,
            status=SyncStatus.SUCCESS,
            team_id=team.id,
            message=message,
            issues_synced=summary.issues_synced,
            run=run,
        )
    return ProjectRefreshResult(
        team_id=team.id,
        status="success",
        projects_synced=summary.projects_synced,
        issues_synced=summary.issues_synced,
        projects_skipped=summary.projects_skipped,
        message=message,
    )
