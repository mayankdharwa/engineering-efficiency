"""App-wide metric settings: working timezone, end-of-day cutoff and adhoc labels."""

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
from ..schemas import AppSettingsIn, AppSettingsOut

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
