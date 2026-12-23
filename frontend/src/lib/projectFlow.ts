import { isoDateToUtcMs } from './timezone.ts'
import type { FlowSegmentOut, FlowStageKey, ProjectFlowOut, ProjectOut } from '../types.ts'

/** Stage labels, in pipeline order, then the passive stages. */
export const STAGE_LABELS: Record<FlowStageKey, string> = {
  backlog: 'Backlog',
  under_consideration: 'Under Consideration',
  with_product_design: 'With Product & Design',
  prd_drafted: 'PRD Drafted',
  prd_complete: 'PRD Complete',
  scoped_for_sprint: 'Scoped for Sprint',
  engineering_planning: 'Engineering Planning',
  dev_in_progress: 'Dev In Progress',
  ready_for_qa: 'Ready for QA',
  qa_in_progress: 'QA In Progress',
  ready_for_uat: 'Ready for UAT',
  release_in_progress: 'Release In Progress',
  completed: 'Completed',
  paused: 'Paused',
  intermittent: 'Intermittent Progress',
}

/**
 * What kind of time a stage is. Colours follow the role, not the stage, so
 * the timeline needs only a few hues: product work, waiting, engineering
 * work, passive (Paused / Intermittent) and anything else.
 */
export type FlowRole = 'product' | 'waitlist' | 'engineering' | 'passive' | 'other'

const STAGE_ROLES: Record<FlowStageKey, FlowRole> = {
  backlog: 'other',
  under_consideration: 'product',
  with_product_design: 'product',
  prd_drafted: 'product',
  prd_complete: 'waitlist',
  scoped_for_sprint: 'engineering',
  engineering_planning: 'engineering',
  dev_in_progress: 'engineering',
  ready_for_qa: 'waitlist',
  qa_in_progress: 'engineering',
  ready_for_uat: 'waitlist',
  release_in_progress: 'engineering',
  completed: 'other',
  paused: 'passive',
  intermittent: 'passive',
}

export const FLOW_ROLES: { role: FlowRole; label: string; description: string }[] = [
  { role: 'product', label: 'Product', description: 'Under Consideration to PRD Drafted' },
  { role: 'waitlist', label: 'Waiting', description: 'PRD Complete, Ready for QA, Ready for UAT' },
  { role: 'engineering', label: 'Engineering', description: 'Scoped for Sprint to Release' },
  { role: 'passive', label: 'Passive', description: 'Paused, Intermittent Progress' },
  { role: 'other', label: 'Other', description: 'Backlog and statuses outside the pipeline' },
]

/** Fill for each role, from the app's own tones (see ``--flow-*`` in index.css). */
export const FLOW_ROLE_COLORS: Record<FlowRole, string> = {
  product: 'var(--flow-product)',
  waitlist: 'var(--flow-waitlist)',
  engineering: 'var(--flow-engineering)',
  passive: 'var(--flow-passive)',
  other: 'var(--flow-other)',
}

export function stageRole(stage: FlowStageKey | null): FlowRole {
  return stage ? STAGE_ROLES[stage] : 'other'
}

export const WAITLIST_STAGES: ReadonlySet<FlowStageKey> = new Set([
  'prd_complete',
  'ready_for_qa',
  'ready_for_uat',
])

export interface StageMetricDef {
  key: string
  label: string
  stage: FlowStageKey
}

/** Stage metrics: time spent in one stage. */
export const STAGE_METRICS: StageMetricDef[] = [
  { key: 'solutioning', label: 'Solutioning Duration', stage: 'prd_drafted' },
  { key: 'engineering_waitlist', label: 'Engineering Waitlist', stage: 'prd_complete' },
  { key: 'planning', label: 'Planning Duration', stage: 'engineering_planning' },
  { key: 'qa_waitlist', label: 'QA Waitlist', stage: 'ready_for_qa' },
  { key: 'uat_waitlist', label: 'UAT Waitlist', stage: 'ready_for_uat' },
]

const MS_PER_DAY = 86_400_000

export function daysBetween(start: string | number, end: string | number): number {
  const from = typeof start === 'number' ? start : Date.parse(start)
  const to = typeof end === 'number' ? end : Date.parse(end)
  return Math.max(0, (to - from) / MS_PER_DAY)
}

/** "<0.1d", "3.2d" under ten days, then whole days ("14d"). */
export function formatDays(days: number | null | undefined): string {
  if (days === null || days === undefined || !Number.isFinite(days)) return '—'
  if (days > 0 && days < 0.1) return '<0.1d'
  if (days < 10) return `${Number(days.toFixed(1))}d`
  return `${Math.round(days)}d`
}

export function stageTime(flow: ProjectFlowOut | null, stage: FlowStageKey) {
  return flow?.stages.find((item) => item.stage === stage) ?? null
}

/** Linear-interpolated percentile of ``values`` (0–100). */
export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const rank = (p / 100) * (sorted.length - 1)
  const low = Math.floor(rank)
  const high = Math.ceil(rank)
  return sorted[low] + (sorted[high] - sorted[low]) * (rank - low)
}

export interface Summary {
  median: number | null
  p90: number | null
  n: number
}

function summarise(values: number[]): Summary {
  return { median: percentile(values, 50), p90: percentile(values, 90), n: values.length }
}

export function withFlow(projects: ProjectOut[]): (ProjectOut & { flow: ProjectFlowOut })[] {
  return projects.filter(
    (project): project is ProjectOut & { flow: ProjectFlowOut } =>
      project.flow !== null && !project.excluded,
  )
}

/**
 * Median and p90 time in ``stage``, over projects that have left it: a
 * project still in the stage has no final figure yet and is left out.
 */
export function stageSummary(projects: ProjectOut[], stage: FlowStageKey): Summary {
  const values = withFlow(projects)
    .map((project) => stageTime(project.flow, stage))
    .filter((item) => item !== null && !item.ongoing)
    .map((item) => item!.days)
  return summarise(values)
}

/** Average UAT loops, over projects that have reached Ready for UAT. */
export function uatLoopSummary(projects: ProjectOut[]): { mean: number | null; n: number } {
  const reached = withFlow(projects).filter(
    (project) => stageTime(project.flow, 'ready_for_uat') !== null,
  )
  if (reached.length === 0) return { mean: null, n: 0 }
  const total = reached.reduce((sum, project) => sum + project.flow.uat_loops, 0)
  return { mean: total / reached.length, n: reached.length }
}

export interface LeadSummary {
  lead: Summary
  active: number | null
  passive: number | null
}

/** Lead time over completed projects only. */
export function leadSummary(projects: ProjectOut[]): LeadSummary {
  const done = withFlow(projects).filter(
    (project) => !project.flow.lead_ongoing && project.flow.lead_days !== null,
  )
  return {
    lead: summarise(done.map((project) => project.flow.lead_days!)),
    active: percentile(
      done.map((project) => project.flow.active_days ?? 0),
      50,
    ),
    passive: percentile(
      done.map((project) => project.flow.passive_days ?? 0),
      50,
    ),
  }
}

/**
 * A value is flagged as slow when it is above the 90th percentile of
 * projects that finished that stage. With only a handful of finished
 * projects the 90th percentile is just the slowest one, so nothing is
 * flagged until ``SLOW_MIN_SAMPLE`` projects have finished it.
 */
export const SLOW_MIN_SAMPLE = 10

export function isSlow(days: number | null | undefined, summary: Summary | undefined): boolean {
  if (days === null || days === undefined || !summary || summary.p90 === null) return false
  return summary.n >= SLOW_MIN_SAMPLE && days > summary.p90
}

export interface FlowSummaries {
  stages: Record<string, Summary>
  uat: { mean: number | null; n: number }
  lead: LeadSummary
}

/** Every headline figure, over all projects with stage history. */
export function flowSummaries(projects: ProjectOut[]): FlowSummaries {
  return {
    stages: Object.fromEntries(
      STAGE_METRICS.map((metric) => [metric.key, stageSummary(projects, metric.stage)]),
    ),
    uat: uatLoopSummary(projects),
    lead: leadSummary(projects),
  }
}

/** The first time the project entered ``stage``, or null if it never did. */
export function firstEnteredAt(
  flow: Pick<ProjectFlowOut, 'segments'> | null | undefined,
  stage: FlowStageKey,
): string | null {
  let first: string | null = null
  for (const segment of flow?.segments ?? []) {
    if (segment.stage !== stage) continue
    if (first === null || Date.parse(segment.started_at) < Date.parse(first)) first = segment.started_at
  }
  return first
}

/**
 * When engineering started: the latest entry into Engineering Planning, or,
 * for a project that never went through it, the first entry into Dev In
 * Progress (the old In Progress status is the same status, renamed). Null
 * while the project has done neither.
 */
export function engineeringStartedAt(
  flow: Pick<ProjectFlowOut, 'segments'> | null | undefined,
): string | null {
  const segments = flow?.segments ?? []
  const latest = (stage: FlowStageKey, pick: (a: number, b: number) => boolean) =>
    segments
      .filter((segment) => segment.stage === stage)
      .reduce<string | null>(
        (best, segment) =>
          best === null || pick(Date.parse(segment.started_at), Date.parse(best))
            ? segment.started_at
            : best,
        null,
      )
  return (
    latest('engineering_planning', (a, b) => a > b) ?? latest('dev_in_progress', (a, b) => a < b)
  )
}

export interface WaitingProject {
  project: ProjectOut & { flow: ProjectFlowOut }
  stage: FlowStageKey
  days: number
}

/** Projects sitting in a waitlist stage now, longest wait first. */
export function waitingNow(projects: ProjectOut[], now: number): WaitingProject[] {
  return withFlow(projects)
    .filter(
      (project) =>
        project.flow.current_stage !== null &&
        WAITLIST_STAGES.has(project.flow.current_stage) &&
        project.flow.current_since !== null,
    )
    .map((project) => ({
      project,
      stage: project.flow.current_stage!,
      days: daysBetween(project.flow.current_since!, now),
    }))
    .sort((a, b) => b.days - a.days)
}

/** The waiting projects grouped by stage, every waitlist stage present. */
export function waitingByStage(
  projects: ProjectOut[],
  now: number,
): { stage: FlowStageKey; items: WaitingProject[] }[] {
  const waiting = waitingNow(projects, now)
  return [...WAITLIST_STAGES].map((stage) => ({
    stage,
    items: waiting.filter((item) => item.stage === stage),
  }))
}

/** One due date the project has had, in the order they were set. */
export interface DueDateStop {
  date: string
  /** UTC midnight of ``date``. */
  at: number
  /** When it was set; null for the first one or the stored target date. */
  changedAt: string | null
  /** 1-based position among the project's due dates. */
  index: number
  count: number
  /** How it moved from the previous due date. */
  move: 'first' | 'later' | 'earlier'
  current: boolean
}

/**
 * Every due date the project has had, from its activity log, oldest first.
 * Falls back to the stored target date when there is no history.
 */
export function dueDateStops(
  project: Pick<ProjectOut, 'due_date_history' | 'target_date'>,
): DueDateStop[] {
  const dates: { date: string; changedAt: string | null }[] = []
  for (const change of project.due_date_history ?? []) {
    if (dates.length === 0 && change.from_date) dates.push({ date: change.from_date, changedAt: null })
    if (!change.to_date) continue
    if (dates[dates.length - 1]?.date === change.to_date) continue
    dates.push({ date: change.to_date, changedAt: change.changed_at })
  }
  if (dates.length === 0 && project.target_date) {
    dates.push({ date: project.target_date, changedAt: null })
  }
  const valid = dates.flatMap((item) => {
    const at = isoDateToUtcMs(item.date)
    return at === null ? [] : [{ ...item, at }]
  })
  return valid.map((item, index) => {
    const previous = valid[index - 1]
    return {
      ...item,
      index: index + 1,
      count: valid.length,
      move: !previous ? 'first' : item.at < previous.at ? 'earlier' : 'later',
      current: index === valid.length - 1,
    }
  })
}

export interface TimelineSegment {
  segment: FlowSegmentOut
  label: string
  role: FlowRole
  /** Days from the row's start. */
  offset: number
  days: number
}

export interface TimelineRow {
  project: ProjectOut & { flow: ProjectFlowOut }
  start: number
  totalDays: number
  ongoing: boolean
  segments: TimelineSegment[]
}

export function segmentLabel(segment: FlowSegmentOut): string {
  if (segment.stage) return STAGE_LABELS[segment.stage]
  return segment.status_name ?? 'Unknown status'
}

/**
 * One row per project, covering its lead time: from the lead start to
 * completion (or ``now``). Segments outside that window are cut off.
 */
export function timelineRows(projects: ProjectOut[], now: number): TimelineRow[] {
  const rows: TimelineRow[] = []
  for (const project of withFlow(projects)) {
    const { flow } = project
    if (flow.segments.length === 0) continue
    const start = Date.parse(flow.lead_started_at ?? flow.segments[0].started_at)
    const end = flow.lead_ended_at ? Date.parse(flow.lead_ended_at) : now
    if (!(end > start)) continue
    const segments: TimelineSegment[] = []
    for (const segment of flow.segments) {
      const from = Math.max(Date.parse(segment.started_at), start)
      const to = Math.min(segment.ongoing ? now : Date.parse(segment.ended_at), end)
      if (!(to > from)) continue
      segments.push({
        segment,
        label: segmentLabel(segment),
        role: stageRole(segment.stage),
        offset: daysBetween(start, from),
        days: daysBetween(from, to),
      })
    }
    rows.push({
      project,
      start,
      totalDays: daysBetween(start, end),
      ongoing: flow.lead_ongoing,
      segments,
    })
  }
  return rows.sort((a, b) => b.totalDays - a.totalDays)
}

function quantile(sorted: readonly number[], q: number): number {
  const position = (sorted.length - 1) * q
  const below = Math.floor(position)
  const above = Math.ceil(position)
  return sorted[below] + (sorted[above] - sorted[below]) * (position - below)
}

/** Spread below which outlier fences stop shrinking, so tight clusters keep some room. */
const MIN_SPREAD_DAYS = 14
/**
 * Tukey fences, in spreads past the quartiles. Starts use the usual outlier
 * fence (history can be cut); ends use the "far out" one, so an upcoming due
 * date stays in view unless it is very far ahead.
 */
const START_FENCE = 1.5
const END_FENCE = 3

export interface TimelineWindow {
  min: number
  max: number
  /** Rows whose start, or whose end, falls outside the window. */
  clippedStarts: number
  clippedEnds: number
}

/**
 * The date range that fits most rows. A start or end that is far out from
 * the rest (past a Tukey fence beyond the quartiles) is left outside, so
 * one project paused for months does not squeeze every other row.
 */
export function fitTimelineWindow(spans: readonly { start: number; end: number }[]): TimelineWindow | null {
  if (spans.length === 0) return null
  const starts = spans.map((span) => span.start).sort((a, b) => a - b)
  const ends = spans.map((span) => span.end).sort((a, b) => a - b)
  if (spans.length < 4) {
    return { min: starts[0], max: ends[ends.length - 1], clippedStarts: 0, clippedEnds: 0 }
  }
  const spread = (values: number[]) =>
    Math.max(quantile(values, 0.75) - quantile(values, 0.25), MIN_SPREAD_DAYS * 86_400_000)
  const lowFence = quantile(starts, 0.25) - START_FENCE * spread(starts)
  const highFence = quantile(ends, 0.75) + END_FENCE * spread(ends)
  const keptStarts = starts.filter((value) => value >= lowFence)
  const keptEnds = ends.filter((value) => value <= highFence)
  return {
    min: keptStarts[0],
    max: keptEnds[keptEnds.length - 1],
    clippedStarts: starts.length - keptStarts.length,
    clippedEnds: ends.length - keptEnds.length,
  }
}

function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return ''
  const text = typeof value === 'number' ? String(Number(value.toFixed(2))) : value
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** The flow table as CSV: one row per project, durations in days. */
export function flowCsv(projects: ProjectOut[]): string {
  const header = [
    'Project',
    'Stage',
    ...STAGE_METRICS.flatMap((metric) => [
      `${metric.label} (days)`,
      `${metric.label} visits`,
    ]),
    'UAT Loop',
    'Lead Time (days)',
    'Active (days)',
    'Passive (days)',
    'Lead ongoing',
  ]
  const lines = [header.map(csvCell).join(',')]
  for (const project of withFlow(projects)) {
    const { flow } = project
    lines.push(
      [
        project.name,
        flow.current_stage ? STAGE_LABELS[flow.current_stage] : flow.current_status_name,
        ...STAGE_METRICS.flatMap((metric) => {
          const time = stageTime(flow, metric.stage)
          return [time?.days ?? null, time?.visits ?? null]
        }),
        flow.uat_loops,
        flow.lead_days,
        flow.active_days,
        flow.passive_days,
        flow.lead_ongoing ? 'yes' : 'no',
      ]
        .map(csvCell)
        .join(','),
    )
  }
  return `${lines.join('\n')}\n`
}
