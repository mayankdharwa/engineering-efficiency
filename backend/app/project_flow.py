"""Delivery-flow metrics for one project, from its stored status changes.

The activity log is turned into back-to-back *segments*: the status a project
was in, from when to when. Segments are matched to stages by Linear status
id (see :mod:`app.project_stages`), so a status renamed in Linear still
counts. Statuses that are no longer part of the pipeline stay in the
segments with the name they had at the time and no stage.

All durations are calendar days, as floats.

* **Stage time (M1–M5)**: every visit to a stage, added up. ``visits`` counts
  them, so back-and-forth is visible. A visit still going on counts up to
  ``now`` and is flagged ``ongoing``.
* **UAT loop (M6)**: each move out of Ready for UAT into an earlier pipeline
  stage, Paused or Intermittent Progress.
* **Lead time (M7)**: from the first move into Under Consideration to the
  last move into Completed. A project that never entered Under Consideration
  starts when it first left Backlog, or when it was created if it was created
  past Backlog. An unfinished project counts up to ``now`` (``lead_ongoing``).
  ``passive_days`` is the part spent in Paused or Intermittent Progress, and
  ``active_days`` is the rest.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import datetime

from .models import ProjectStatusChange
from .project_stages import (
    BACKLOG,
    COMPLETED,
    PASSIVE_KEYS,
    PIPELINE,
    READY_FOR_UAT,
    UNDER_CONSIDERATION,
    StageMap,
    pipeline_index,
)

SECONDS_PER_DAY = 86_400.0
_STAGE_ORDER = {stage.key: index for index, stage in enumerate(PIPELINE)}


@dataclass
class FlowSegment:
    status_id: str | None
    status_name: str | None
    stage: str | None
    started_at: datetime
    ended_at: datetime
    ongoing: bool = False

    @property
    def days(self) -> float:
        return _days(self.started_at, self.ended_at)


@dataclass
class StageTime:
    stage: str
    days: float
    visits: int
    ongoing: bool = False


@dataclass
class ProjectFlow:
    current_stage: str | None
    current_status_name: str | None
    current_since: datetime | None
    uat_loops: int
    lead_started_at: datetime | None
    lead_ended_at: datetime | None
    lead_days: float | None
    active_days: float | None
    passive_days: float | None
    lead_ongoing: bool
    stages: list[StageTime] = field(default_factory=list)
    segments: list[FlowSegment] = field(default_factory=list)


@dataclass(frozen=True)
class _Status:
    id: str | None
    name: str | None


def _days(start: datetime, end: datetime) -> float:
    return max(0.0, (end - start).total_seconds() / SECONDS_PER_DAY)


def _same(a: _Status, b: _Status) -> bool:
    if a.id or b.id:
        return a.id == b.id
    return a.name == b.name


def build_segments(
    changes: list[ProjectStatusChange],
    *,
    created_at: datetime | None,
    current: _Status,
    now: datetime,
    stages: StageMap,
) -> list[FlowSegment]:
    """Turn status changes into consecutive segments ending at ``now``.

    The first segment starts at ``created_at`` in the first change's
    ``from`` status. The last one is the project's current status (as last
    synced), even if the log's final ``to`` status disagrees.
    """
    ordered = sorted(changes, key=lambda change: change.changed_at)
    if ordered:
        first = ordered[0]
        status = _Status(first.from_status_id, first.from_status_name)
        cursor = created_at if created_at and created_at <= first.changed_at else None
        if cursor is None:
            cursor = first.changed_at
    else:
        status = current
        cursor = created_at
    if cursor is None:
        return []

    raw: list[tuple[_Status, datetime, datetime]] = []
    for change in ordered:
        if change.changed_at > cursor:
            raw.append((status, cursor, change.changed_at))
            cursor = change.changed_at
        status = _Status(change.to_status_id, change.to_status_name)
    end = max(now, cursor)
    if current.id or current.name:
        status = current
    raw.append((status, cursor, end))

    merged: list[tuple[_Status, datetime, datetime]] = []
    for item in raw:
        if merged and _same(merged[-1][0], item[0]):
            previous = merged[-1]
            # A rename shows up as A -> A; keep the newest name.
            merged[-1] = (item[0], previous[1], item[2])
        else:
            merged.append(item)

    return [
        FlowSegment(
            status_id=status.id,
            status_name=status.name,
            stage=stages.stage_of(status.id),
            started_at=start,
            ended_at=stop,
            ongoing=index == len(merged) - 1,
        )
        for index, (status, start, stop) in enumerate(merged)
    ]


def count_uat_loops(changes: Iterable[ProjectStatusChange], stages: StageMap) -> int:
    uat_index = _STAGE_ORDER[READY_FOR_UAT]
    loops = 0
    for change in changes:
        if stages.stage_of(change.from_status_id) != READY_FOR_UAT:
            continue
        target = stages.stage_of(change.to_status_id)
        if target in PASSIVE_KEYS:
            loops += 1
            continue
        index = pipeline_index(target)
        if index is not None and index < uat_index:
            loops += 1
    return loops


def _lead_start(
    changes: list[ProjectStatusChange],
    segments: list[FlowSegment],
    created_at: datetime | None,
    stages: StageMap,
) -> datetime | None:
    for change in changes:
        if stages.stage_of(change.to_status_id) == UNDER_CONSIDERATION:
            return change.changed_at
    if not segments:
        return created_at
    if segments[0].stage != BACKLOG:
        return segments[0].started_at
    for change in changes:
        if stages.stage_of(change.to_status_id) != BACKLOG:
            return change.changed_at
    return None


def _lead_end(
    changes: list[ProjectStatusChange],
    current_stage: str | None,
    completed_at: datetime | None,
    stages: StageMap,
) -> datetime | None:
    if current_stage != COMPLETED:
        return None
    for change in reversed(changes):
        if stages.stage_of(change.to_status_id) == COMPLETED:
            return change.changed_at
    return completed_at


def compute_project_flow(
    changes: list[ProjectStatusChange],
    *,
    status_id: str | None,
    status_name: str | None,
    created_at: datetime | None,
    completed_at: datetime | None,
    now: datetime,
    stages: StageMap,
) -> ProjectFlow:
    ordered = sorted(changes, key=lambda change: change.changed_at)
    current = _Status(status_id, status_name)
    segments = build_segments(
        ordered, created_at=created_at, current=current, now=now, stages=stages
    )
    current_stage = stages.stage_of(status_id)

    totals: dict[str, StageTime] = {}
    for segment in segments:
        if segment.stage is None or segment.stage == COMPLETED:
            continue
        entry = totals.setdefault(segment.stage, StageTime(segment.stage, 0.0, 0))
        entry.days += segment.days
        entry.visits += 1
        entry.ongoing = entry.ongoing or segment.ongoing
    # Pipeline order first, then the passive stages.
    stage_times = sorted(
        totals.values(),
        key=lambda item: _STAGE_ORDER.get(item.stage, len(_STAGE_ORDER)),
    )

    lead_start = _lead_start(ordered, segments, created_at, stages)
    lead_end = _lead_end(ordered, current_stage, completed_at, stages)
    lead_ongoing = lead_end is None
    window_end = lead_end or now
    lead_days = active_days = passive_days = None
    if lead_start is not None and window_end >= lead_start:
        lead_days = _days(lead_start, window_end)
        passive_days = 0.0
        for segment in segments:
            if segment.stage not in PASSIVE_KEYS:
                continue
            start = max(segment.started_at, lead_start)
            stop = min(segment.ended_at, window_end)
            if stop > start:
                passive_days += _days(start, stop)
        passive_days = min(passive_days, lead_days)
        active_days = lead_days - passive_days

    last = segments[-1] if segments else None
    return ProjectFlow(
        current_stage=current_stage,
        current_status_name=status_name,
        current_since=last.started_at if last else None,
        uat_loops=count_uat_loops(ordered, stages),
        lead_started_at=lead_start,
        lead_ended_at=lead_end,
        lead_days=lead_days,
        active_days=active_days,
        passive_days=passive_days,
        lead_ongoing=lead_ongoing,
        stages=stage_times,
        segments=segments,
    )
