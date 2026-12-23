"""Pydantic request/response schemas for the public API."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from .group_colors import FALLBACK_GROUP_COLOR, GroupColorError, normalize_hex

# Allowed currency symbols for a team's cost configuration.
CurrencySymbol = Literal["€", "$", "₹"]


class LinearConfigIn(BaseModel):
    api_key: str = Field(min_length=1)


class LinearConfigOut(BaseModel):
    configured: bool
    viewer_name: str | None = None
    viewer_email: str | None = None
    organization_name: str | None = None
    updated_at: datetime | None = None


class ConnectionTestOut(BaseModel):
    ok: bool
    message: str
    viewer_name: str | None = None
    organization_name: str | None = None


UserRoleName = Literal["admin", "manager", "reader"]


def normalize_username(value: str) -> str:
    username = value.strip()
    if not username:
        raise ValueError("Username is required.")
    if any(ch.isspace() for ch in username):
        raise ValueError("Username cannot contain spaces.")
    return username.lower()


class AuthCredentialsIn(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=8, max_length=128)

    @field_validator("username")
    @classmethod
    def normalize_username_field(cls, value: str) -> str:
        return normalize_username(value)


class AuthStatusOut(BaseModel):
    authenticated: bool
    setup_required: bool
    username: str | None = None
    role: UserRoleName | None = None


class UserOut(BaseModel):
    id: int
    username: str
    role: UserRoleName


class UserCreateIn(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=8, max_length=128)
    role: UserRoleName = "reader"

    @field_validator("username")
    @classmethod
    def normalize_username_field(cls, value: str) -> str:
        return normalize_username(value)


class UserUpdateIn(BaseModel):
    role: UserRoleName | None = None
    password: str | None = Field(default=None, min_length=8, max_length=128)


class AppSettingsOut(BaseModel):
    timezone: str
    day_cutoff_hour: int
    adhoc_labels: list[str]


class AppSettingsIn(BaseModel):
    """Partial update: omitted (or null) fields keep their stored value."""

    timezone: str | None = Field(default=None, min_length=1, max_length=64)
    day_cutoff_hour: int | None = Field(default=None, ge=0, le=23)
    # Linear label names that mark an issue (or a whole project) as adhoc.
    # Normalised by the router: trimmed, empties dropped, de-duplicated
    # case-insensitively. An empty result is rejected.
    adhoc_labels: list[Annotated[str, Field(max_length=255)]] | None = Field(
        default=None, max_length=50
    )


class ProjectStatusOut(BaseModel):
    id: str
    name: str
    type: str | None = None


class ProjectStageOut(BaseModel):
    key: str
    label: str
    passive: bool = False
    # M1-M5 metric this stage feeds, when it feeds one.
    metric: str | None = None
    metric_label: str | None = None
    waitlist: bool = False
    status_id: str | None = None
    status_name: str | None = None
    # "saved" when chosen in Settings, "name" when matched by name.
    matched_by: Literal["saved", "name"] | None = None


class ProjectStageConfigOut(BaseModel):
    stages: list[ProjectStageOut]
    statuses: list[ProjectStatusOut]


class ProjectStageConfigIn(BaseModel):
    """Stage key -> Linear status id. ``null`` goes back to matching by name."""

    stages: dict[str, str | None]


class TeamOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    linear_id: str
    key: str
    name: str
    description: str | None = None
    color: str | None = None
    issue_count: int
    last_synced_at: datetime | None = None


class IssueOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    identifier: str
    title: str
    state_name: str | None = None
    state_type: str | None = None
    estimate: float | None = None
    assignee_name: str | None = None
    project_name: str | None = None
    cycle_id: int | None = None
    labels: list[str] = []
    created_at: datetime | None = None
    completed_at: datetime | None = None


class SyncRunOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    kind: str
    status: str
    message: str | None = None
    issues_synced: int
    started_at: datetime
    finished_at: datetime | None = None


class RefreshResult(BaseModel):
    team_id: int
    status: str
    issues_synced: int
    members_synced: int = 0
    cycle_name: str | None = None
    message: str | None = None


class MemberMetricsOut(BaseModel):
    linear_id: str | None = None
    name: str
    email: str | None = None
    group_id: int | None = None
    group_name: str | None = None
    group_color: str | None = None
    counts_toward_capacity: bool = True
    unavailable_days: float
    capacity_points: float
    taken_points: float
    done_points: float
    adhoc_points: float
    planned_points: float
    expected_points: float
    unestimated_count: int
    planning_efficiency: float | None = None
    velocity: float | None = None
    bandwidth_efficiency: float | None = None


class VelocityTrendPointOut(BaseModel):
    date: str
    progress: float
    done_points: float
    expected_points: float
    velocity: float | None = None


class AdhocByDayPointOut(BaseModel):
    date: str
    assignee: str
    linear_id: str | None = None
    group_id: int | None = None
    points: float


class GroupMetricsOut(BaseModel):
    group_id: int | None = None
    label: str
    color: str | None = None
    members: int
    capacity_points: float
    taken_points: float
    done_points: float
    adhoc_points: float
    planned_points: float
    expected_points: float
    unestimated_count: int
    planning_efficiency: float | None = None
    velocity: float | None = None
    bandwidth_efficiency: float | None = None
    velocity_trend: list[VelocityTrendPointOut] = []


class CycleHeaderOut(BaseModel):
    """Shared cycle-header fields; subclasses stay flat on the wire."""

    team_id: int
    ready: bool
    message: str | None = None
    cycle_id: int | None = None
    cycle_linear_id: str | None = None
    cycle_name: str | None = None
    cycle_number: int | None = None
    starts_at: datetime | None = None
    ends_at: datetime | None = None
    working_days: float
    default_working_days: float
    working_days_overridden: bool
    points_per_day: float


class TeamStatsOut(CycleHeaderOut):
    progress: float = 0.0
    total_taken_points: float
    total_done_points: float
    total_adhoc_points: float
    total_planned_points: float
    total_capacity_points: float
    unestimated_issues: int
    planning_efficiency: float | None = None
    velocity: float | None = None
    bandwidth_efficiency: float | None = None
    currency: CurrencySymbol = "$"
    man_day_cost: int = 0
    members: list[MemberMetricsOut] = []
    groups: list[GroupMetricsOut] = []
    velocity_trend: list[VelocityTrendPointOut] = []
    adhoc_dates: list[str] = []
    adhoc_by_day: list[AdhocByDayPointOut] = []


class AnalyticsMemberOut(BaseModel):
    linear_id: str | None = None
    name: str
    group_id: int | None = None
    group_name: str | None = None
    group_color: str | None = None
    counts_toward_capacity: bool = True
    planning_efficiency: float | None = None
    velocity: float | None = None
    bandwidth_efficiency: float | None = None


class AnalyticsGroupOut(BaseModel):
    group_id: int | None = None
    label: str
    color: str | None = None
    members: int
    planning_efficiency: float | None = None
    velocity: float | None = None
    bandwidth_efficiency: float | None = None


class AnalyticsCycleOut(BaseModel):
    cycle_id: int
    cycle_name: str | None = None
    cycle_number: int | None = None
    starts_at: datetime | None = None
    ends_at: datetime | None = None
    planning_efficiency: float | None = None
    velocity: float | None = None
    bandwidth_efficiency: float | None = None
    groups: list[AnalyticsGroupOut] = []
    members: list[AnalyticsMemberOut] = []


class TeamAnalyticsOut(BaseModel):
    """Cycle-on-cycle efficiency for the most recent cycles of one team."""

    team_id: int
    cycle_limit: int
    cycles: list[AnalyticsCycleOut] = []


class GroupOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    color: str = FALLBACK_GROUP_COLOR

    @field_validator("color", mode="before")
    @classmethod
    def default_missing_color(cls, value: str | None) -> str:
        return value or FALLBACK_GROUP_COLOR


class TeamCostOut(BaseModel):
    team_id: int
    currency: CurrencySymbol
    man_day_cost: int


class TeamCostIn(BaseModel):
    currency: CurrencySymbol
    man_day_cost: int = Field(ge=0)


class GroupIn(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    color: str | None = None

    @field_validator("color")
    @classmethod
    def validate_color(cls, value: str | None) -> str | None:
        if value is None or value.strip() == "":
            return None
        try:
            return normalize_hex(value)
        except GroupColorError as exc:
            raise ValueError(str(exc)) from exc


class CycleMemberOut(BaseModel):
    linear_id: str
    name: str
    email: str | None = None
    group_id: int | None = None
    group_name: str | None = None
    unavailable_days: float
    counts_toward_capacity: bool = True


class CycleOut(BaseModel):
    """A stored cycle for a team, used by the cycle picker."""

    id: int
    linear_id: str
    name: str | None = None
    number: int | None = None
    starts_at: datetime | None = None
    ends_at: datetime | None = None
    archived_at: datetime | None = None
    is_current: bool = False


class CycleSettingsOut(CycleHeaderOut):
    archived_at: datetime | None = None
    is_current: bool = False
    groups: list[GroupOut] = []
    members: list[CycleMemberOut] = []


class CycleMemberAvailabilityIn(BaseModel):
    linear_id: str
    unavailable_days: float = Field(default=0, ge=0, le=60)
    counts_toward_capacity: bool | None = None
    group_id: int | None = None


class CycleSettingsIn(BaseModel):
    working_days: float | None = Field(default=None, ge=0, le=60)
    starts_at: datetime | None = None
    ends_at: datetime | None = None
    members: list[CycleMemberAvailabilityIn] = []


class CycleFinalizeIn(BaseModel):
    refresh_issues: bool = False


class CycleFinalizeOut(CycleSettingsOut):
    loaded_next_cycle: bool = False
    issues_refreshed: int | None = None


class ProjectIssueOut(BaseModel):
    id: int
    identifier: str
    title: str
    state_name: str | None = None
    state_type: str | None = None
    estimate: float | None = None
    assignee_name: str | None = None
    created_at: datetime | None = None
    completed_at: datetime | None = None


class ProjectDueDateChangeOut(BaseModel):
    changed_at: datetime
    from_date: str | None = None
    to_date: str | None = None
    from_activity: bool = True


class FlowSegmentOut(BaseModel):
    status_id: str | None = None
    status_name: str | None = None
    stage: str | None = None
    started_at: datetime
    ended_at: datetime
    ongoing: bool = False


class StageTimeOut(BaseModel):
    stage: str
    days: float
    visits: int
    ongoing: bool = False


class ProjectFlowOut(BaseModel):
    """Delivery-flow metrics; durations are calendar days."""

    current_stage: str | None = None
    current_status_name: str | None = None
    current_since: datetime | None = None
    uat_loops: int = 0
    lead_started_at: datetime | None = None
    lead_ended_at: datetime | None = None
    lead_days: float | None = None
    active_days: float | None = None
    passive_days: float | None = None
    lead_ongoing: bool = True
    stages: list[StageTimeOut] = []
    segments: list[FlowSegmentOut] = []


class ProjectOut(BaseModel):
    id: int
    linear_id: str
    name: str
    state: str | None = None
    status_name: str | None = None
    start_date: str | None = None
    target_date: str | None = None
    completed_at: datetime | None = None
    canceled_at: datetime | None = None
    archived_at: datetime | None = None
    last_synced_at: datetime | None = None
    excluded: bool = False
    issue_count: int
    points: float
    done_points: float
    unestimated_issues: int
    incurred_cost: float = 0
    cost: float
    currency: CurrencySymbol = "$"
    man_day_cost: int = 0
    status_id: str | None = None
    stage: str | None = None
    linear_created_at: datetime | None = None
    flow: ProjectFlowOut | None = None
    due_date_history: list[ProjectDueDateChangeOut] = []
    issues: list[ProjectIssueOut] = []


class ProjectUpdateIn(BaseModel):
    excluded: bool


class ProjectRefreshResult(BaseModel):
    team_id: int
    status: str
    projects_synced: int
    issues_synced: int
    projects_skipped: int = 0
    message: str | None = None


class DataImportOut(BaseModel):
    ok: bool = True
    teams: int
    cycles: int
    issues: int
    members: int
    projects: int = 0
