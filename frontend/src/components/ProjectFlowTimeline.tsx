import { colorLegend, defineChart, dot, link, ruleX, text } from '@tanstack/charts'
import { decorative } from '@tanstack/charts/mark/decorative'
import { Chart } from '@tanstack/charts/react/tooltip'
import { scaleLinear } from '@tanstack/charts/scales/linear'
import { tooltip } from '@tanstack/charts/tooltip'
import { ArrowDownIcon, ArrowUpIcon } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { chartHeight, TOOLTIP_MAX_WIDTH_STYLE, truncateLabel } from '../lib/chart'
import { dayUnit, formatCalendarDate, formatDate, formatDateTime, formatUtcDay } from '../lib/format'
import {
  FLOW_ROLE_COLORS,
  FLOW_ROLES,
  dueDateStops,
  fitTimelineWindow,
  formatDays,
  type DueDateStop,
  type FlowRole,
  type TimelineRow,
} from '../lib/projectFlow'
import {
  calendarDaysUntil,
  isoDateInTimeZone,
  isoDateToUtcMs,
  MS_PER_DAY,
  wallClockMs,
} from '../lib/timezone'
import type { ProjectOut } from '../types'
import { OptionSelect } from './OptionSelect'

const ROW_LIMIT = 25
const NAME_MAX = 28
/** Pulled-in due dates are drawn this far above the row, in rows. */
const PULLIN_LIFT = 0.3
const CHECK_OFFSET = 12
const COLOR_OPEN_FILL = 'var(--card)'
const COLOR_MARK = 'var(--foreground)'
const COLOR_TODAY = 'var(--flow-today)'
const COLOR_COMPLETE = 'var(--flow-complete)'
const COLOR_PULLIN = 'var(--flow-pullin)'
const COLOR_REMAINING = 'var(--muted-foreground)'
const COLOR_EDGE = 'var(--muted-foreground)'

type SortKey = 'lead' | 'start' | 'due' | 'name'

const SORT_OPTIONS: { value: SortKey; label: string }[] = [
  { value: 'lead', label: 'Lead time' },
  { value: 'start', label: 'Lead start' },
  { value: 'due', label: 'Current due date' },
  { value: 'name', label: 'Project name' },
]

const ROLE_LABEL = Object.fromEntries(FLOW_ROLES.map((item) => [item.role, item.label])) as Record<
  FlowRole,
  string
>

interface RowBase {
  projectId: number
  project: string
  y: number
}

interface StageMark extends RowBase {
  kind: 'stage'
  key: string
  series: string
  stage: string
  legacy: boolean
  x1: number
  x2: number
  days: number
  ongoing: boolean
  startedAt: string
  endedAt: string
}

interface DueMark extends RowBase, DueDateStop {
  kind: 'due'
  key: string
  /** The due date this one replaced, when it moved. */
  previous: DueDateStop | null
}

interface PullInMark extends RowBase {
  kind: 'pullin'
  key: string
  x1: number
  x2: number
  from: DueDateStop
  to: DueDateStop
}

interface StartMark extends RowBase {
  kind: 'start'
  key: string
  x: number
  startedAt: string
}

/** Open project: from today to its current due date, when that is still ahead. */
interface RemainingMark extends RowBase {
  kind: 'remaining'
  key: string
  x1: number
  x2: number
  due: DueDateStop
}

/** A start or current due date outside the visible range, labelled at the edge. */
interface EdgeMark extends RowBase {
  kind: 'edge'
  key: string
  x: number
  side: 'left' | 'right'
  label: string
  of: StartMark | DueMark
}

interface CheckMark extends RowBase {
  kind: 'check'
  key: string
  x: number
  completedAt: string
}

type Mark = StageMark | DueMark | PullInMark | StartMark | RemainingMark | EdgeMark | CheckMark

/** Calendar days from today to a future due date, in the user's timezone. */
function daysLeftLabel(date: string, timeZone: string): string {
  const days = calendarDaysUntil(date, timeZone)
  if (days === null) return 'Past due'
  if (days === 0) return 'Due today'
  return `${days} ${dayUnit(days)} from today`
}

function movement(from: number, to: number): string {
  const days = Math.round(Math.abs(to - from) / MS_PER_DAY)
  if (days === 0) return 'Unchanged'
  return `${days} ${dayUnit(days)} ${to > from ? 'later' : 'earlier'}`
}

// Due-date stops walk the history and parse dates; sorting asks for them often.
const stopsCache = new WeakMap<TimelineRow['project'], ReturnType<typeof dueDateStops>>()
function cachedStops(project: TimelineRow['project']): ReturnType<typeof dueDateStops> {
  let stops = stopsCache.get(project)
  if (!stops) {
    stops = dueDateStops(project)
    stopsCache.set(project, stops)
  }
  return stops
}

function currentDue(row: TimelineRow): number | null {
  const stops = cachedStops(row.project)
  return stops.length > 0 ? stops[stops.length - 1].at : null
}

function sortRows(rows: TimelineRow[], key: SortKey, descending: boolean): TimelineRow[] {
  const sign = descending ? -1 : 1
  const value = (row: TimelineRow): number | string | null => {
    if (key === 'lead') return row.totalDays
    if (key === 'start') return row.start
    if (key === 'due') return currentDue(row)
    return row.project.name.toLocaleLowerCase()
  }
  return [...rows].sort((left, right) => {
    const a = value(left)
    const b = value(right)
    if (a === null && b === null) return 0
    if (a === null) return 1
    if (b === null) return -1
    if (a === b) return 0
    return (a < b ? -1 : 1) * sign
  })
}

/**
 * Calendar dates (due dates, Today) sit at UTC midnight of the local day, so
 * instants (stage changes, now, completion) are moved onto the local wall
 * clock to share that axis; otherwise an open line overshoots Today.
 */
function marksFor(rows: readonly TimelineRow[], timeZone: string) {
  const stages: StageMark[] = []
  const starts: StartMark[] = []
  const earlierDues: DueMark[] = []
  const currentDues: DueMark[] = []
  const pullIns: PullInMark[] = []
  const remaining: RemainingMark[] = []
  const checks: CheckMark[] = []
  const spans: { start: number; end: number }[] = []
  rows.forEach((row, y) => {
    const base = { projectId: row.project.id, project: row.project.name, y }
    const origin = wallClockMs(row.start, timeZone)
    row.segments.forEach((item, position) => {
      const x1 = origin + item.offset * MS_PER_DAY
      const mark: StageMark = {
        ...base,
        kind: 'stage',
        key: `${row.project.id}-s${position}`,
        series: ROLE_LABEL[item.role],
        stage: item.label,
        legacy: item.segment.stage === null,
        x1,
        x2: x1 + item.days * MS_PER_DAY,
        days: item.days,
        ongoing: item.segment.ongoing,
        startedAt: item.segment.started_at,
        endedAt: item.segment.ended_at,
      }
      stages.push(mark)
    })
    const first = row.segments[0]
    if (first) {
      starts.push({
        ...base,
        kind: 'start',
        key: `${row.project.id}-start`,
        x: origin + first.offset * MS_PER_DAY,
        startedAt: first.segment.started_at,
      })
    }
    const stops = cachedStops(row.project)
    stops.forEach((stop, index) => {
      const previous = stops[index - 1] ?? null
      const mark: DueMark = { ...base, ...stop, kind: 'due', key: `${row.project.id}-d${index}`, previous }
      ;(stop.current ? currentDues : earlierDues).push(mark)
      if (previous && stop.move === 'earlier') {
        pullIns.push({
          ...base,
          kind: 'pullin',
          key: `${row.project.id}-p${index}`,
          y: y - PULLIN_LIFT,
          x1: previous.at,
          x2: stop.at,
          from: previous,
          to: stop,
        })
      }
    })
    const lineStart = origin + (row.segments[0]?.offset ?? 0) * MS_PER_DAY
    const lineEnd = origin + row.totalDays * MS_PER_DAY
    const due = stops[stops.length - 1]
    if (row.ongoing && due && due.at > lineEnd) {
      remaining.push({
        ...base,
        kind: 'remaining',
        key: `${row.project.id}-r`,
        x1: lineEnd,
        x2: due.at,
        due,
      })
    }
    // Every due date, earlier ones included, so a pulled-in date is never fitted away unseen.
    const dueAts = stops.map((stop) => stop.at)
    spans.push({ start: Math.min(lineStart, ...dueAts), end: Math.max(lineEnd, ...dueAts) })
    const completedAt = row.project.flow.lead_ended_at
    if (!row.ongoing && completedAt) {
      checks.push({
        ...base,
        kind: 'check',
        key: `${row.project.id}-c`,
        x: wallClockMs(Date.parse(completedAt), timeZone),
        completedAt,
      })
    }
  })
  return { stages, starts, earlierDues, currentDues, pullIns, remaining, checks, spans }
}

function TimelineTooltipBody({ datum: hovered, timeZone }: { datum: Mark | undefined; timeZone: string }) {
  if (!hovered) return null
  const datum = hovered.kind === 'edge' ? hovered.of : hovered
  const rows: [string, string][] = []
  if (datum.kind === 'remaining') {
    rows.push(['Due date', formatCalendarDate(datum.due.date)])
    rows.push(['Left', daysLeftLabel(datum.due.date, timeZone)])
  } else if (datum.kind === 'stage') {
    rows.push(['Stage', `${datum.stage}${datum.legacy ? ' (old status)' : ''}`])
    rows.push(['Time', `${formatDays(datum.days)}${datum.ongoing ? ' so far' : ''}`])
    rows.push(['From', formatDate(datum.startedAt, timeZone)])
    rows.push(['To', datum.ongoing ? 'Now' : formatDate(datum.endedAt, timeZone)])
  } else if (datum.kind === 'due') {
    rows.push([datum.current ? 'Current due date' : 'Earlier due date', formatCalendarDate(datum.date)])
    rows.push(['Due date', `${datum.index} of ${datum.count}`])
    if (datum.previous) {
      rows.push([
        datum.move === 'earlier' ? 'Pulled in' : 'Pushed out',
        `${movement(datum.previous.at, datum.at)}, from ${formatCalendarDate(datum.previous.date)}`,
      ])
    }
    if (datum.changedAt) rows.push(['Changed', formatDateTime(datum.changedAt, timeZone)])
  } else if (datum.kind === 'pullin') {
    rows.push(['Due date pulled in', movement(datum.from.at, datum.to.at)])
    rows.push(['From', formatCalendarDate(datum.from.date)])
    rows.push(['To', formatCalendarDate(datum.to.date)])
  } else if (datum.kind === 'start') {
    rows.push(['Lead time started', formatDate(datum.startedAt, timeZone)])
  } else {
    rows.push(['Completed', formatDate(datum.completedAt, timeZone)])
  }
  if (hovered.kind === 'edge') rows.push(['Shown', 'At the edge; outside the visible range'])
  return (
    <div className="flex max-w-xs flex-col gap-1.5">
      <p className="text-sm font-medium text-pretty">{datum.project}</p>
      <div className="grid grid-cols-[auto_auto] items-center justify-between gap-x-8 gap-y-0.5 text-sm">
        {rows.map(([label, value]) => (
          <FragmentRow key={label} label={label} value={value} />
        ))}
      </div>
    </div>
  )
}

function FragmentRow({ label, value }: { label: string; value: string }) {
  return (
    <>
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right tabular-nums">{value}</span>
    </>
  )
}

/** Key for the due-date marks, which the colour legend does not cover. */
function MarkerLegend() {
  return (
    <ul className="flex flex-wrap items-center justify-center gap-x-5 gap-y-1 text-[11px] text-muted-foreground">
      <li className="inline-flex items-center gap-1.5">
        <span className="inline-flex size-3.5 items-center justify-center rounded-full bg-card text-[10px] font-semibold text-foreground ring-1 ring-border">
          S
        </span>
        Lead time start
      </li>
      <li className="inline-flex items-center gap-1.5">
        <span className="inline-flex size-3.5 items-center justify-center rounded-full bg-card text-[10px] font-semibold text-foreground ring-1 ring-border">
          D
        </span>
        Current due date
      </li>
      <li className="inline-flex items-center gap-1.5">
        <span className="inline-block size-2.5 rounded-full border-2 border-foreground bg-card" />
        Earlier due date
      </li>
      <li className="inline-flex items-center gap-1.5">
        <span className="inline-block w-5 border-t-2 border-dashed border-muted-foreground" />
        Today to the due date
      </li>
      <li className="inline-flex items-center gap-1.5">
        <span className="inline-block w-5 border-t-2 border-dotted border-foreground" />
        Due date pulled in
      </li>
      <li className="inline-flex items-center gap-1.5">
        <span className="font-semibold" style={{ color: COLOR_COMPLETE }}>
          ✓
        </span>
        Completed
      </li>
      <li className="inline-flex items-center gap-1.5">
        <span className="inline-block h-3 border-l-2 border-dashed" style={{ borderColor: COLOR_TODAY }} />
        Today
      </li>
    </ul>
  )
}

/**
 * Stage timeline in calendar time: one line per project from the start of
 * its lead time to completion (or today), coloured by the kind of stage,
 * with every due date it has had marked on the same row.
 */
export function ProjectFlowTimeline({
  rows,
  timeZone,
  onSelect,
}: {
  rows: TimelineRow[]
  timeZone: string
  onSelect: (project: ProjectOut) => void
}) {
  const [showAll, setShowAll] = useState(false)
  const [sortKey, setSortKey] = useState<SortKey>('lead')
  const [descending, setDescending] = useState(true)
  const [fullRange, setFullRange] = useState(false)
  const sorted = useMemo(() => sortRows(rows, sortKey, descending), [rows, sortKey, descending])
  const visible = useMemo(
    () => (showAll ? sorted : sorted.slice(0, ROW_LIMIT)),
    [sorted, showAll],
  )
  const marks = useMemo(() => marksFor(visible, timeZone), [visible, timeZone])
  const labels = useMemo(
    () => visible.map((row) => truncateLabel(row.project.name, NAME_MAX)),
    [visible],
  )
  const today = useMemo(
    () => isoDateToUtcMs(isoDateInTimeZone(new Date().toISOString(), timeZone)),
    [timeZone],
  )

  const fitted = useMemo(() => fitTimelineWindow(marks.spans), [marks])
  const clipped = (fitted?.clippedStarts ?? 0) + (fitted?.clippedEnds ?? 0)

  const definition = useMemo(() => {
    if (fitted === null) return null
    const all = [
      ...marks.spans.flatMap((span) => [span.start, span.end]),
      ...marks.earlierDues.map((mark) => mark.at),
    ]
    const min = fullRange ? Math.min(...all) : fitted.min
    const max = fullRange ? Math.max(...all) : fitted.max
    const pad = Math.max((max - min) * 0.04, 2 * MS_PER_DAY)
    const inside = (x: number) => x >= min && x <= max
    const clamp = <T extends { x1: number; x2: number }>(items: T[]) =>
      items.flatMap((item) => {
        const x1 = Math.max(item.x1, min)
        const x2 = Math.min(item.x2, max)
        return x2 > x1 ? [{ ...item, x1, x2 }] : []
      })
    const edge = (of: StartMark | DueMark, x: number, letter: string): EdgeMark => {
      const side = x < min ? 'left' : 'right'
      const day = formatUtcDay(of.kind === 'due' ? of.at : x)
      return {
        projectId: of.projectId,
        project: of.project,
        y: of.y,
        kind: 'edge',
        key: `${of.key}-edge`,
        x: side === 'left' ? min : max,
        side,
        label: side === 'left' ? `◂ ${letter} ${day}` : `${letter} ${day} ▸`,
        of,
      }
    }
    const stages = clamp(marks.stages)
    const remaining = clamp(marks.remaining)
    const pullIns = clamp(marks.pullIns)
    const earlierDues = marks.earlierDues.filter((mark) => inside(mark.at))
    const currentDues = marks.currentDues.filter((mark) => inside(mark.at))
    const checks = marks.checks.filter((mark) => inside(mark.x))
    const dueEdges = marks.currentDues.filter((mark) => !inside(mark.at)).map((mark) => edge(mark, mark.at, 'D'))
    const startEdges = marks.starts.filter((mark) => !inside(mark.x)).map((mark) => edge(mark, mark.x, 'S'))
    // When S and D are cut at the same edge of one row, give them one label.
    const edges = [
      ...startEdges.map((start) => {
        const due = dueEdges.find((mark) => mark.y === start.y && mark.side === start.side)
        if (!due) return start
        const both = `S ${start.label.replace(/^◂ S |^S | ▸$/g, '')} · D ${due.label.replace(/^◂ D |^D | ▸$/g, '')}`
        return { ...start, label: start.side === 'left' ? `◂ ${both}` : `${both} ▸` }
      }),
      ...dueEdges.filter((due) => !startEdges.some((start) => start.y === due.y && start.side === due.side)),
    ]
    // Skip an S that would sit on one of the row's due-date marks (about one
    // marker width apart), as the due-date chart did; the D or dot wins.
    const near = (max - min + 2 * pad) * 0.012
    const dueByRow = new Map<number, number[]>()
    for (const mark of [...earlierDues, ...currentDues]) {
      dueByRow.set(mark.y, [...(dueByRow.get(mark.y) ?? []), mark.at])
    }
    const starts = marks.starts.filter(
      (mark) => inside(mark.x) && !(dueByRow.get(mark.y) ?? []).some((at) => Math.abs(at - mark.x) < near),
    )
    const todayMark = today !== null && today >= min - pad && today <= max + pad ? today : null
    const todayOnRight = todayMark !== null && todayMark > min + (max - min) / 2
    return defineChart({
      marks: [
        ...(todayMark === null
          ? []
          : [ruleX([todayMark], { id: 'today', stroke: COLOR_TODAY, strokeWidth: 1.5, strokeDasharray: '4 4' })]),
        link(remaining, {
          x1: 'x1',
          x2: 'x2',
          y1: 'y',
          y2: 'y',
          key: 'key',
          stroke: COLOR_REMAINING,
          strokeWidth: 2,
          strokeDasharray: '4 3',
          lineCap: 'butt',
        }),
        link(stages, {
          x1: 'x1',
          x2: 'x2',
          y1: 'y',
          y2: 'y',
          key: 'key',
          color: 'series',
          strokeWidth: 2,
          lineCap: 'butt',
        }),
        link(pullIns, {
          x1: 'x1',
          x2: 'x2',
          y1: 'y',
          y2: 'y',
          key: 'key',
          stroke: COLOR_PULLIN,
          strokeWidth: 2,
          strokeDasharray: '2 3',
          lineCap: 'butt',
        }),
        dot(earlierDues, {
          x: 'at',
          y: 'y',
          key: 'key',
          r: 4.5,
          fill: COLOR_OPEN_FILL,
          stroke: COLOR_MARK,
          strokeWidth: 2,
        }),
        dot(starts, { x: 'x', y: 'y', key: 'key', r: 7, fill: COLOR_OPEN_FILL }),
        text(starts, {
          x: 'x',
          y: 'y',
          key: 'key',
          text: () => 'S',
          fill: COLOR_MARK,
          fontSize: 11,
          fontWeight: 600,
        }),
        dot(currentDues, { x: 'at', y: 'y', key: 'key', r: 7, fill: COLOR_OPEN_FILL }),
        text(currentDues, {
          x: 'at',
          y: 'y',
          key: 'key',
          text: () => 'D',
          fill: COLOR_MARK,
          fontSize: 11,
          fontWeight: 600,
        }),
        text(edges, {
          x: 'x',
          y: 'y',
          key: 'key',
          text: (mark) => mark.label,
          anchor: (mark) => (mark.side === 'left' ? 'start' : 'end'),
          dy: -10,
          fill: COLOR_EDGE,
          fontSize: 10,
          fontWeight: 600,
        }),
        text(checks, {
          x: 'x',
          y: 'y',
          key: 'key',
          text: () => '✓',
          dx: CHECK_OFFSET,
          fill: COLOR_COMPLETE,
          fontSize: 13,
          fontWeight: 600,
        }),
        ...(todayMark === null
          ? []
          : [
              decorative(
                text([todayMark], {
                  id: 'today-label',
                  x: (value) => value,
                  y: () => 1,
                  yScale: 'today',
                  text: () => 'Today',
                  anchor: todayOnRight ? 'end' : 'start',
                  dx: todayOnRight ? -6 : 6,
                  dy: 10,
                  fill: COLOR_TODAY,
                  fontSize: 11,
                  fontWeight: 600,
                }),
              ),
            ]),
      ],
      scales: {
        x: {
          scale: scaleLinear().domain([min - pad, max + pad]),
          grid: true,
          axis: { label: 'Date', ticks: { format: (value) => formatUtcDay(Number(value)) } },
        },
        y: {
          scale: scaleLinear().domain([-0.75, visible.length - 0.5]),
          reverse: true,
          grid: false,
          axis: {
            ticks: {
              values: visible.map((_, index) => index),
              format: (value: number) => labels[Math.round(value)] ?? '',
            },
            tickLabels: { thin: false },
          },
        },
        // Fixed 0..1 axis used only to park the "Today" label at the plot top.
        today: { scale: scaleLinear().domain([0, 1]), channel: 'y', axis: false },
      },
      color: {
        domain: FLOW_ROLES.map((item) => item.label),
        range: FLOW_ROLES.map((item) => FLOW_ROLE_COLORS[item.role]),
        legend: colorLegend({ placement: 'top' }),
      },
      margin: {
        left: Math.ceil(Math.max(0, ...labels.map((label) => label.length)) * 6.4 + 24),
        right: 32,
        bottom: 44,
      },
      // The default ring is filled with the chart background, which hides an open dot on hover.
      focusRing: { fill: 'none', stroke: COLOR_MARK, strokeWidth: 1.5, radius: 8 },
      tooltip: {
        use: tooltip,
        items: [
          { id: 'project', label: 'Project', text: (point) => (point.datum as Mark).project },
        ],
      },
    })
  }, [fitted, fullRange, labels, marks, today, visible.length])

  if (rows.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No projects with stage history in this view. Refresh the team to download it.
      </p>
    )
  }

  const byId = new Map(visible.map((row) => [row.project.id, row.project]))

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-end gap-2">
        {clipped > 0 && (
          <div className="mr-auto flex items-center gap-2 text-sm text-muted-foreground">
            {fullRange
              ? 'Showing the full date range.'
              : `${clipped} ${clipped === 1 ? 'date sits' : 'dates sit'} far outside the rest, cut at the edge.`}
            <Button variant="ghost" size="sm" onClick={() => setFullRange((value) => !value)}>
              {fullRange ? 'Fit to most projects' : 'Show full range'}
            </Button>
          </div>
        )}
        <Label htmlFor="timeline-sort" className="font-normal text-muted-foreground">
          Sort
        </Label>
        <div className="w-48">
          <OptionSelect
            items={SORT_OPTIONS}
            value={sortKey}
            onValueChange={setSortKey}
            id="timeline-sort"
            className="w-full"
            aria-label="Sort by"
          />
        </div>
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label={descending ? 'Descending' : 'Ascending'}
          title={descending ? 'Descending' : 'Ascending'}
          onClick={() => setDescending((value) => !value)}
        >
          {descending ? <ArrowDownIcon /> : <ArrowUpIcon />}
        </Button>
      </div>
      {definition === null ? (
        <p className="text-sm text-muted-foreground">Nothing to plot.</p>
      ) : (
        <Chart
          definition={definition}
          height={chartHeight(visible.length, { perRow: 36, padding: 110 })}
          ariaLabel="Stage timeline: each project's stages and due dates over time"
          style={TOOLTIP_MAX_WIDTH_STYLE}
          onSelect={(point) => {
            const project = byId.get((point?.datum as Mark | undefined)?.projectId ?? -1)
            if (project) onSelect(project)
          }}
          renderTooltipBody={({ points }) => (
            <TimelineTooltipBody datum={points[0]?.datum as Mark | undefined} timeZone={timeZone} />
          )}
        />
      )}
      <MarkerLegend />
      {rows.length > ROW_LIMIT && (
        <div className="flex justify-end">
          <Button variant="ghost" size="sm" onClick={() => setShowAll((value) => !value)}>
            {showAll ? `Show first ${ROW_LIMIT}` : `Show all ${rows.length}`}
          </Button>
        </div>
      )}
    </div>
  )
}
