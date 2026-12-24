export type UserRole = 'admin' | 'manager' | 'reader'

export interface AuthStatusOut {
  authenticated: boolean
  google_configured: boolean
  allowed_domain: string
  email: string | null
  role: UserRole | null
  owner: boolean
}

export interface UserOut {
  id: number
  email: string
  role: UserRole
  /** Set in the server config (EE_OWNER_EMAIL): always admin, cannot be removed. */
  owner: boolean
}

export interface GroupOut {
  id: number
  name: string
  color: string
}

export interface LinearConfigOut {
  configured: boolean
  viewer_name: string | null
  viewer_email: string | null
  organization_name: string | null
  updated_at: string | null
}

export interface ConnectionTestOut {
  ok: boolean
  message: string
  viewer_name: string | null
  organization_name: string | null
}

export interface AppSettingsOut {
  timezone: string
  day_cutoff_hour: number
  /** Labels (case-insensitive) that mark an issue or its project as adhoc. */
  adhoc_labels: string[]
}

/** Partial settings update: omitted fields keep their saved value. */
export interface AppSettingsIn {
  timezone?: string
  day_cutoff_hour?: number
  adhoc_labels?: string[]
}

export interface TeamOut {
  id: number
  linear_id: string
  key: string
  name: string
  description: string | null
  color: string | null
  issue_count: number
  last_synced_at: string | null
}

export interface IssueOut {
  id: number
  identifier: string
  title: string
  state_name: string | null
  state_type: string | null
  estimate: number | null
  assignee_name: string | null
  project_name: string | null
  cycle_id: number | null
  labels: string[]
  created_at: string | null
  completed_at: string | null
}

export interface RefreshResult {
  team_id: number
  status: string
  issues_synced: number
  members_synced: number
  cycle_name: string | null
  message: string | null
}

/** Shared point totals and ratios used by member and group metric rows. */
export interface PointMetrics {
  capacity_points: number
  taken_points: number
  done_points: number
  adhoc_points: number
  planned_points: number
  expected_points: number
  unestimated_count: number
  planning_efficiency: number | null
  velocity: number | null
  bandwidth_efficiency: number | null
}

export interface MemberMetricsOut extends PointMetrics {
  linear_id: string | null
  name: string
  email: string | null
  group_id: number | null
  group_name: string | null
  group_color: string | null
  counts_toward_capacity: boolean
  unavailable_days: number
}

export interface VelocityTrendPointOut {
  date: string
  progress: number
  done_points: number
  expected_points: number
  velocity: number | null
}

export interface AdhocByDayPointOut {
  date: string
  assignee: string
  linear_id: string | null
  group_id: number | null
  points: number
}

export interface GroupMetricsOut extends PointMetrics {
  group_id: number | null
  label: string
  color: string | null
  members: number
  velocity_trend: VelocityTrendPointOut[]
}

/** Shared cycle header fields used by stats and cycle settings. */
export interface CycleSnapshot {
  team_id: number
  /** Cycle snapshot is loaded. */
  ready: boolean
  message: string | null
  cycle_id: number | null
  cycle_linear_id: string | null
  cycle_name: string | null
  cycle_number: number | null
  starts_at: string | null
  ends_at: string | null
  working_days: number
  default_working_days: number
  working_days_overridden: boolean
  points_per_day: number
}

export interface TeamStatsOut extends CycleSnapshot {
  /** Elapsed working-day fraction 0..1. */
  progress: number
  total_taken_points: number
  total_done_points: number
  total_adhoc_points: number
  total_planned_points: number
  total_capacity_points: number
  unestimated_issues: number
  planning_efficiency: number | null
  velocity: number | null
  bandwidth_efficiency: number | null
  currency: string
  man_day_cost: number
  members: MemberMetricsOut[]
  groups: GroupMetricsOut[]
  velocity_trend: VelocityTrendPointOut[]
  adhoc_dates: string[]
  adhoc_by_day: AdhocByDayPointOut[]
}

export interface AnalyticsMemberOut {
  linear_id: string | null
  name: string
  group_id: number | null
  group_name: string | null
  group_color: string | null
  counts_toward_capacity: boolean
  planning_efficiency: number | null
  velocity: number | null
  bandwidth_efficiency: number | null
}

export interface AnalyticsGroupOut {
  group_id: number | null
  label: string
  color: string | null
  members: number
  planning_efficiency: number | null
  velocity: number | null
  bandwidth_efficiency: number | null
}

export interface AnalyticsCycleOut {
  cycle_id: number
  cycle_name: string | null
  cycle_number: number | null
  starts_at: string | null
  ends_at: string | null
  planning_efficiency: number | null
  velocity: number | null
  bandwidth_efficiency: number | null
  groups: AnalyticsGroupOut[]
  members: AnalyticsMemberOut[]
}

export interface TeamAnalyticsOut {
  team_id: number
  cycle_limit: number
  cycles: AnalyticsCycleOut[]
}

export interface CycleMemberOut {
  linear_id: string
  name: string
  email: string | null
  group_id: number | null
  group_name: string | null
  unavailable_days: number
  counts_toward_capacity: boolean
}

export interface CycleOut {
  id: number
  linear_id: string
  name: string | null
  number: number | null
  starts_at: string | null
  ends_at: string | null
  archived_at: string | null
  is_current: boolean
}

export interface CycleSettingsOut extends CycleSnapshot {
  archived_at: string | null
  is_current: boolean
  groups: GroupOut[]
  members: CycleMemberOut[]
}

export interface TeamCostOut {
  team_id: number
  currency: string
  man_day_cost: number
}

export interface CycleMemberAvailabilityIn {
  linear_id: string
  unavailable_days: number
  counts_toward_capacity?: boolean
  group_id?: number | null
}

export interface CycleSettingsIn {
  working_days?: number | null
  starts_at?: string | null
  ends_at?: string | null
  members?: CycleMemberAvailabilityIn[]
}

export interface CycleFinalizeIn {
  refresh_issues?: boolean
}

export interface CycleFinalizeOut extends CycleSettingsOut {
  loaded_next_cycle: boolean
  issues_refreshed: number | null
}

export interface DataImportOut {
  ok: boolean
  teams: number
  cycles: number
  issues: number
  members: number
  projects: number
}

export interface ProjectIssueOut {
  id: number
  identifier: string
  title: string
  state_name: string | null
  state_type: string | null
  estimate: number | null
  assignee_name: string | null
  created_at: string | null
  completed_at: string | null
}

export interface ProjectDueDateChangeOut {
  changed_at: string
  from_date: string | null
  to_date: string | null
  from_activity: boolean
}

/** Delivery-flow stage keys, in pipeline order, then the passive stages. */
export type FlowStageKey =
  | 'backlog'
  | 'under_consideration'
  | 'with_product_design'
  | 'prd_drafted'
  | 'prd_complete'
  | 'scoped_for_sprint'
  | 'engineering_planning'
  | 'dev_in_progress'
  | 'ready_for_qa'
  | 'qa_in_progress'
  | 'ready_for_uat'
  | 'release_in_progress'
  | 'completed'
  | 'paused'
  | 'intermittent'

export interface FlowSegmentOut {
  status_id: string | null
  /** Status name when the project was in it (may be an old or renamed status). */
  status_name: string | null
  /** Null for statuses that are not part of the stage pipeline. */
  stage: FlowStageKey | null
  started_at: string
  ended_at: string
  ongoing: boolean
}

export interface StageTimeOut {
  stage: FlowStageKey
  /** Calendar days, summed across every visit. */
  days: number
  visits: number
  ongoing: boolean
}

export interface ProjectFlowOut {
  current_stage: FlowStageKey | null
  current_status_name: string | null
  current_since: string | null
  uat_loops: number
  lead_started_at: string | null
  lead_ended_at: string | null
  lead_days: number | null
  active_days: number | null
  passive_days: number | null
  lead_ongoing: boolean
  stages: StageTimeOut[]
  segments: FlowSegmentOut[]
}

export interface ProjectStatusOut {
  id: string
  name: string
  type: string | null
}

export interface ProjectStageOut {
  key: FlowStageKey
  label: string
  passive: boolean
  metric: string | null
  metric_label: string | null
  waitlist: boolean
  status_id: string | null
  status_name: string | null
  matched_by: 'saved' | 'name' | null
}

export interface ProjectStageConfigOut {
  stages: ProjectStageOut[]
  statuses: ProjectStatusOut[]
}

export interface ProjectStageConfigIn {
  /** Stage key -> Linear status id; null goes back to matching by name. */
  stages: Partial<Record<FlowStageKey, string | null>>
}

export interface ProjectOut {
  id: number
  linear_id: string
  name: string
  state: string | null
  status_name: string | null
  start_date: string | null
  target_date: string | null
  completed_at: string | null
  canceled_at: string | null
  archived_at: string | null
  last_synced_at: string | null
  excluded: boolean
  issue_count: number
  points: number
  done_points: number
  unestimated_issues: number
  incurred_cost: number
  cost: number
  currency: string
  man_day_cost: number
  status_id: string | null
  /** Pipeline stage of the current status; null when it is not one. */
  stage: FlowStageKey | null
  linear_created_at: string | null
  flow: ProjectFlowOut | null
  due_date_history: ProjectDueDateChangeOut[]
  issues: ProjectIssueOut[]
}

export interface ProjectRefreshResult {
  team_id: number
  status: string
  projects_synced: number
  issues_synced: number
  projects_skipped: number
  message: string | null
}
