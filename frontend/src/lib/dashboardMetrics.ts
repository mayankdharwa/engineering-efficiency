import type {
  AdhocByDayPointOut,
  GroupOut,
  MemberMetricsOut,
  TeamStatsOut,
  VelocityTrendPointOut,
} from '../types'
import {
  DEFAULT_POINTS_PER_DAY,
  fullCapacityPoints,
  pointsToManDays,
} from './capacity'
import { combineGroups, filterAdhocByDay, filterMembers, type MetricTotals } from './groups'
import { isAllSelected } from './filterSelection'

/** Headline totals shown on the dashboard cards (team or selected groups). */
export type DashboardHeadline = MetricTotals

export interface DashboardCosts {
  manDayCost: number
  currency: string
  adhocCost: number
  unutilizedPoints: number
  unutilizedCost: number
}

/** Capacity left for work once planned leave is taken out of gross capacity. */
export interface CycleCapacity {
  /** `available ÷ gross`, or null when there is no capacity. */
  ratio: number | null
  /** Working days × points/day for every counting member, before leave. */
  grossPoints: number
  /** Points lost to planned leave. */
  leavePoints: number
  leaveDays: number
}

export interface DashboardView {
  summary: DashboardHeadline
  cycleCapacity: CycleCapacity
  velocityTrend: VelocityTrendPointOut[]
  chartMembers: MemberMetricsOut[]
  adhocDates: string[]
  adhocByDay: AdhocByDayPointOut[]
  groupOptions: GroupOut[]
  costs: DashboardCosts
  pointsPerDay: number
  fullCapacityPoints: number
}

function emptyHeadline(): DashboardHeadline {
  return {
    planning: null,
    velocity: null,
    bandwidth: null,
    planned: 0,
    taken: 0,
    done: 0,
    capacity: 0,
    adhoc: 0,
    unestimated: 0,
  }
}

function headlineFromStats(stats: TeamStatsOut): DashboardHeadline {
  return {
    planning: stats.planning_efficiency,
    velocity: stats.velocity,
    bandwidth: stats.bandwidth_efficiency,
    planned: stats.total_planned_points,
    taken: stats.total_taken_points,
    done: stats.total_done_points,
    capacity: stats.total_capacity_points,
    adhoc: stats.total_adhoc_points,
    unestimated: stats.unestimated_issues,
  }
}

/**
 * Share of gross capacity still available after planned leave. Only members who
 * count toward capacity contribute; leave is capped at the cycle's working days
 * (matching how capacity is floored at zero).
 */
export function computeCycleCapacity(
  members: MemberMetricsOut[],
  workingDays: number,
  pointsPerDay: number,
): CycleCapacity {
  let leaveDays = 0
  let counting = 0
  for (const member of members) {
    if (member.linear_id === null || !member.counts_toward_capacity) continue
    counting += 1
    leaveDays += Math.min(Math.max(member.unavailable_days, 0), workingDays)
  }
  const grossPoints = counting * workingDays * pointsPerDay
  const leavePoints = leaveDays * pointsPerDay
  return {
    ratio: grossPoints > 0 ? (grossPoints - leavePoints) / grossPoints : null,
    grossPoints,
    leavePoints,
    leaveDays,
  }
}

export function buildDashboardView(
  stats: TeamStatsOut | undefined,
  selectedGroups: Set<string>,
): DashboardView {
  const pointsPerDay = stats?.points_per_day ?? DEFAULT_POINTS_PER_DAY
  const workingDays = stats?.working_days ?? 0
  const groupSummary =
    stats && !isAllSelected(selectedGroups)
      ? combineGroups(
          stats.groups,
          selectedGroups,
          stats.members,
          stats.working_days,
          stats.progress * stats.working_days,
          pointsPerDay,
        )
      : null

  const summary: DashboardHeadline =
    groupSummary ?? (stats ? headlineFromStats(stats) : emptyHeadline())

  const manDayCost = stats?.man_day_cost ?? 0
  const currency = stats?.currency ?? '$'
  const unutilizedPoints = Math.max(0, summary.capacity - summary.taken)

  const chartMembers = filterMembers(stats?.members ?? [], selectedGroups)

  return {
    summary,
    cycleCapacity: computeCycleCapacity(chartMembers, workingDays, pointsPerDay),
    velocityTrend: groupSummary ? groupSummary.trend : (stats?.velocity_trend ?? []),
    chartMembers,
    adhocDates: stats?.adhoc_dates ?? [],
    adhocByDay: filterAdhocByDay(stats?.adhoc_by_day ?? [], selectedGroups),
    groupOptions: (stats?.groups ?? [])
      .filter((group) => group.group_id !== null)
      .map((group) => ({
        id: group.group_id as number,
        name: group.label,
        color: group.color ?? '',
      })),
    costs: {
      manDayCost,
      currency,
      adhocCost: pointsToManDays(summary.adhoc, pointsPerDay) * manDayCost,
      unutilizedPoints,
      unutilizedCost: pointsToManDays(unutilizedPoints, pointsPerDay) * manDayCost,
    },
    pointsPerDay,
    fullCapacityPoints: fullCapacityPoints(workingDays, pointsPerDay),
  }
}
