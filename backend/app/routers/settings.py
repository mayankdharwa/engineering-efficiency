"""App-wide settings: working timezone, end-of-day cutoff, adhoc labels and project stages."""

from __future__ import annotations

from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from ..app_settings import (
    DEFAULT_DAY_CUTOFF_HOUR,
    DEFAULT_TIMEZONE,
    AppSettingsView,
    get_app_settings,
    normalise_labels,
)
from ..auth import require_admin
from ..database import get_db
from ..models import AppSettings
from ..project_stages import (
    STAGE_KEYS,
    STAGE_METRICS,
    STAGES,
    WAITLIST_STAGES,
    match_stage_statuses,
    stage_overrides,
    stored_statuses,
)
from ..schemas import (
    AppSettingsIn,
    AppSettingsOut,
    ProjectStageConfigIn,
    ProjectStageConfigOut,
    ProjectStageOut,
    ProjectStatusOut,
)

router = APIRouter(prefix="/settings", tags=["settings"])


def _to_out(preferences: AppSettingsView) -> AppSettingsOut:
    return AppSettingsOut(
        timezone=preferences.timezone,
        day_cutoff_hour=preferences.day_cutoff_hour,
        adhoc_labels=list(preferences.adhoc_labels),
    )


@router.get("", response_model=AppSettingsOut)
def read_settings(db: Session = Depends(get_db)) -> AppSettingsOut:
    return _to_out(get_app_settings(db))


@router.put("", response_model=AppSettingsOut, dependencies=[Depends(require_admin)])
def update_settings(
    payload: AppSettingsIn, db: Session = Depends(get_db)
) -> AppSettingsOut:
    """Validate and persist the provided settings; omitted fields are unchanged."""
    if payload.timezone is not None:
        try:
            ZoneInfo(payload.timezone)
        except (ZoneInfoNotFoundError, ValueError) as exc:
            raise HTTPException(
                status_code=400, detail=f"Unknown timezone: {payload.timezone}"
            ) from exc

    adhoc_labels: list[str] | None = None
    if payload.adhoc_labels is not None:
        adhoc_labels = normalise_labels(payload.adhoc_labels)
        if not adhoc_labels:
            raise HTTPException(
                status_code=400, detail="At least one adhoc label is required."
            )

    row = db.get(AppSettings, 1)
    if row is None:
        row = AppSettings(
            id=1, timezone=DEFAULT_TIMEZONE, day_cutoff_hour=DEFAULT_DAY_CUTOFF_HOUR
        )
        db.add(row)

    if payload.timezone is not None:
        row.timezone = payload.timezone
    if payload.day_cutoff_hour is not None:
        row.day_cutoff_hour = payload.day_cutoff_hour
    if adhoc_labels is not None:
        row.adhoc_labels = adhoc_labels
    db.commit()

    return _to_out(get_app_settings(db))


def _stage_config(db: Session) -> ProjectStageConfigOut:
    statuses = sorted(stored_statuses(db), key=lambda status: (status.position, status.name))
    names = {status.linear_id: status.name for status in statuses}
    overrides = stage_overrides(db)
    resolved = match_stage_statuses(statuses, overrides)
    metrics = {stage_key: (key, label) for key, label, stage_key in STAGE_METRICS}
    stages: list[ProjectStageOut] = []
    for stage in STAGES:
        status_id = resolved.get(stage.key)
        metric = metrics.get(stage.key)
        matched_by = None
        if status_id:
            matched_by = "saved" if overrides.get(stage.key) == status_id else "name"
        stages.append(
            ProjectStageOut(
                key=stage.key,
                label=stage.label,
                passive=stage.passive,
                metric=metric[0] if metric else None,
                metric_label=metric[1] if metric else None,
                waitlist=stage.key in WAITLIST_STAGES,
                status_id=status_id,
                status_name=names.get(status_id) if status_id else None,
                matched_by=matched_by,
            )
        )
    return ProjectStageConfigOut(
        stages=stages,
        statuses=[
            ProjectStatusOut(id=status.linear_id, name=status.name, type=status.type)
            for status in statuses
        ],
    )


@router.get("/project-stages", response_model=ProjectStageConfigOut)
def read_project_stages(db: Session = Depends(get_db)) -> ProjectStageConfigOut:
    """Delivery-flow stages and the Linear project status each one uses."""
    return _stage_config(db)


@router.put(
    "/project-stages",
    response_model=ProjectStageConfigOut,
    dependencies=[Depends(require_admin)],
)
def update_project_stages(
    payload: ProjectStageConfigIn, db: Session = Depends(get_db)
) -> ProjectStageConfigOut:
    """Save the status chosen for each stage. Omitted stages are unchanged."""
    unknown = sorted(set(payload.stages) - set(STAGE_KEYS))
    if unknown:
        raise HTTPException(status_code=400, detail=f"Unknown stage: {', '.join(unknown)}")
    known = {status.linear_id for status in stored_statuses(db)}
    overrides = stage_overrides(db)
    for key, status_id in payload.stages.items():
        if status_id is None:
            overrides.pop(key, None)
            continue
        if status_id not in known:
            raise HTTPException(
                status_code=400, detail=f"Unknown Linear project status: {status_id}"
            )
        overrides[key] = status_id

    # One status can back only one stage: otherwise the later stage silently
    # gets nothing (Completed shown as Release, say, so lead time never ends).
    resolved = match_stage_statuses(stored_statuses(db), overrides)
    labels = {stage.key: stage.label for stage in STAGES}
    for key, status_id in payload.stages.items():
        if status_id is None:
            continue
        clashes = [
            other for other, chosen in resolved.items() if other != key and chosen == status_id
        ]
        if clashes:
            names = ", ".join(labels[other] for other in clashes)
            raise HTTPException(
                status_code=400,
                detail=f"That status is already used by {names}; pick another for {labels[key]}.",
            )

    row = db.get(AppSettings, 1)
    if row is None:
        row = AppSettings(
            id=1, timezone=DEFAULT_TIMEZONE, day_cutoff_hour=DEFAULT_DAY_CUTOFF_HOUR
        )
        db.add(row)
    row.project_stage_statuses = overrides or None
    db.commit()
    return _stage_config(db)
