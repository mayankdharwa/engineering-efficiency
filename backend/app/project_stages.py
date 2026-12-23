"""Delivery-flow stages and the Linear project statuses they map to.

Projects move through a fixed pipeline of Linear project statuses::

    Backlog -> Under Consideration -> With Product & Design -> PRD Drafted ->
    PRD Complete -> Scoped for Sprint -> Engineering Planning ->
    Dev In Progress -> Ready for QA -> QA In Progress -> Ready for UAT ->
    Release In Progress -> Completed

Paused and Intermittent Progress sit outside the pipeline; time spent in
them is *passive*.

Each stage is matched to one Linear status **by id**, so renaming a status in
Linear does not break the history. The id comes from an explicit choice saved
in Settings, or else from the first stored Linear status whose name matches
the stage (case-insensitive, ``&`` read as ``and``).
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field

from sqlalchemy import select
from sqlalchemy.orm import Session

from .models import AppSettings, ProjectStatus


@dataclass(frozen=True)
class StageDef:
    key: str
    label: str
    names: tuple[str, ...]
    passive: bool = False


PIPELINE: tuple[StageDef, ...] = (
    StageDef("backlog", "Backlog", ("Backlog",)),
    StageDef("under_consideration", "Under Consideration", ("Under Consideration",)),
    StageDef(
        "with_product_design",
        "With Product & Design",
        ("With Product & Design", "With Product and Design"),
    ),
    StageDef("prd_drafted", "PRD Drafted", ("PRD Drafted",)),
    StageDef("prd_complete", "PRD Complete", ("PRD Complete",)),
    StageDef("scoped_for_sprint", "Scoped for Sprint", ("Scoped for Sprint",)),
    StageDef("engineering_planning", "Engineering Planning", ("Engineering Planning",)),
    StageDef("dev_in_progress", "Dev In Progress", ("Dev In Progress",)),
    StageDef("ready_for_qa", "Ready for QA", ("Ready for QA",)),
    StageDef("qa_in_progress", "QA In Progress", ("QA In Progress",)),
    StageDef("ready_for_uat", "Ready for UAT", ("Ready for UAT",)),
    StageDef("release_in_progress", "Release In Progress", ("Release In Progress",)),
    StageDef("completed", "Completed", ("Completed",)),
)
PASSIVE: tuple[StageDef, ...] = (
    StageDef("paused", "Paused", ("Paused",), passive=True),
    StageDef(
        "intermittent",
        "Intermittent Progress",
        ("Intermittent Progress", "Intermittent"),
        passive=True,
    ),
)
STAGES: tuple[StageDef, ...] = PIPELINE + PASSIVE
STAGE_KEYS: tuple[str, ...] = tuple(stage.key for stage in STAGES)
_PIPELINE_INDEX = {stage.key: index for index, stage in enumerate(PIPELINE)}

# Projects at this stage or later (plus passive ones) get their activity log
# and issues downloaded on a team refresh.
TRACKING_FROM = "prd_drafted"
COMPLETED = "completed"
UNDER_CONSIDERATION = "under_consideration"
BACKLOG = "backlog"
READY_FOR_UAT = "ready_for_uat"
PASSIVE_KEYS = frozenset(stage.key for stage in PASSIVE)

# M1-M5: time spent in one stage.
STAGE_METRICS: tuple[tuple[str, str, str], ...] = (
    ("solutioning", "Solutioning Duration", "prd_drafted"),
    ("engineering_waitlist", "Engineering Waitlist", "prd_complete"),
    ("planning", "Planning Duration", "engineering_planning"),
    ("qa_waitlist", "QA Waitlist", "ready_for_qa"),
    ("uat_waitlist", "UAT Waitlist", "ready_for_uat"),
)
WAITLIST_STAGES = frozenset({"prd_complete", "ready_for_qa", "ready_for_uat"})


def normalise_status_name(name: str) -> str:
    text = name.casefold().replace("&", " and ")
    return re.sub(r"\s+", " ", text).strip()


def pipeline_index(key: str | None) -> int | None:
    """Position of a pipeline stage; ``None`` for passive or unknown keys."""
    if key is None:
        return None
    return _PIPELINE_INDEX.get(key)


@dataclass(frozen=True)
class StageMap:
    """Resolved stage key -> Linear status id (``None`` when not found)."""

    status_by_key: Mapping[str, str | None]
    key_by_status: Mapping[str, str] = field(init=False)

    def __post_init__(self) -> None:
        reverse: dict[str, str] = {}
        for key in STAGE_KEYS:
            status_id = self.status_by_key.get(key)
            if status_id and status_id not in reverse:
                reverse[status_id] = key
        object.__setattr__(self, "key_by_status", reverse)

    def stage_of(self, status_id: str | None) -> str | None:
        if not status_id:
            return None
        return self.key_by_status.get(status_id)

    def status_of(self, key: str) -> str | None:
        return self.status_by_key.get(key)

    def tracked_status_ids(self) -> frozenset[str]:
        """PRD Drafted onwards, Completed included, plus Paused and Intermittent."""
        start = _PIPELINE_INDEX[TRACKING_FROM]
        keys = [stage.key for stage in PIPELINE[start:]] + [s.key for s in PASSIVE]
        return frozenset(
            status_id for key in keys if (status_id := self.status_by_key.get(key))
        )

    def open_tracked_status_ids(self) -> frozenset[str]:
        """Tracked statuses refreshed on every team sync (Completed excluded)."""
        completed = self.status_by_key.get(COMPLETED)
        return frozenset(sid for sid in self.tracked_status_ids() if sid != completed)


def match_stage_statuses(
    statuses: Iterable[ProjectStatus],
    overrides: Mapping[str, str] | None = None,
) -> dict[str, str | None]:
    """Pick a status id for every stage: a saved choice, else a name match.

    A saved choice is kept only while that status still exists, unless no
    statuses have been downloaded yet. Name matches use Linear's order
    (``position``) to break ties.
    """
    ordered = sorted(statuses, key=lambda status: (status.position, status.name))
    known = {status.linear_id for status in ordered}
    by_name: dict[str, str] = {}
    for status in ordered:
        by_name.setdefault(normalise_status_name(status.name), status.linear_id)

    resolved: dict[str, str | None] = {}
    for stage in STAGES:
        chosen = (overrides or {}).get(stage.key)
        if isinstance(chosen, str) and chosen and (not known or chosen in known):
            resolved[stage.key] = chosen
            continue
        resolved[stage.key] = next(
            (
                by_name[normalised]
                for name in stage.names
                if (normalised := normalise_status_name(name)) in by_name
            ),
            None,
        )
    return resolved


def stage_overrides(db: Session) -> dict[str, str]:
    row = db.get(AppSettings, 1)
    raw = row.project_stage_statuses if row is not None else None
    if not isinstance(raw, dict):
        return {}
    return {
        key: value
        for key, value in raw.items()
        if key in STAGE_KEYS and isinstance(value, str) and value
    }


def stored_statuses(db: Session) -> list[ProjectStatus]:
    return list(db.scalars(select(ProjectStatus)).all())


def resolve_stage_map(db: Session) -> StageMap:
    return StageMap(match_stage_statuses(stored_statuses(db), stage_overrides(db)))


def upsert_project_statuses(db: Session, remote: Iterable[dict]) -> list[ProjectStatus]:
    """Replace the stored workspace statuses with Linear's current list."""
    existing = {row.linear_id: row for row in stored_statuses(db)}
    seen: set[str] = set()
    rows: list[ProjectStatus] = []
    for item in remote:
        status_id = item.get("id")
        name = item.get("name")
        if not isinstance(status_id, str) or not isinstance(name, str):
            continue
        if item.get("archivedAt"):
            continue
        row = existing.get(status_id)
        if row is None:
            row = ProjectStatus(linear_id=status_id)
            db.add(row)
            existing[status_id] = row
        row.name = name.strip()
        row.type = item.get("type")
        position = item.get("position")
        row.position = float(position) if isinstance(position, (int, float)) else 0.0
        seen.add(status_id)
        rows.append(row)
    for status_id, row in existing.items():
        if status_id not in seen:
            db.delete(row)
    return rows
