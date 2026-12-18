"""App-wide metric preferences: working timezone, end-of-day cutoff and adhoc labels.

All values are stored in a singleton :class:`~app.models.AppSettings` row so
they can be edited from the Settings page. When no row exists yet (or a value
is unset) the defaults below are used.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from zoneinfo import ZoneInfo

from sqlalchemy.orm import Session

from .models import AppSettings

DEFAULT_TIMEZONE = "UTC"
DEFAULT_DAY_CUTOFF_HOUR = 19
DEFAULT_ADHOC_LABELS: tuple[str, ...] = ("Adhoc",)


@dataclass(frozen=True)
class AppSettingsView:
    """Resolved preferences, independent of whether a DB row exists."""

    timezone: str = DEFAULT_TIMEZONE
    day_cutoff_hour: int = DEFAULT_DAY_CUTOFF_HOUR
    adhoc_labels: tuple[str, ...] = DEFAULT_ADHOC_LABELS

    @property
    def zone(self) -> ZoneInfo:
        """The timezone as a :class:`~zoneinfo.ZoneInfo`."""
        return ZoneInfo(self.timezone)


def normalise_labels(labels: Iterable[object] | None) -> list[str]:
    """Strip names, drop empties and de-duplicate case-insensitively.

    The first spelling of a name wins, so ``["Adhoc", " adhoc ", ""]`` becomes
    ``["Adhoc"]``. Non-string entries are ignored.
    """
    result: list[str] = []
    seen: set[str] = set()
    for label in labels or ():
        if not isinstance(label, str):
            continue
        name = label.strip()
        key = name.casefold()
        if not name or key in seen:
            continue
        seen.add(key)
        result.append(name)
    return result


def get_app_settings(db: Session) -> AppSettingsView:
    """Read the singleton settings row, falling back to the defaults."""
    row = db.get(AppSettings, 1)
    if row is None:
        return AppSettingsView()
    labels = normalise_labels(row.adhoc_labels)
    return AppSettingsView(
        timezone=row.timezone or DEFAULT_TIMEZONE,
        day_cutoff_hour=(
            row.day_cutoff_hour
            if row.day_cutoff_hour is not None
            else DEFAULT_DAY_CUTOFF_HOUR
        ),
        adhoc_labels=tuple(labels) if labels else DEFAULT_ADHOC_LABELS,
    )
