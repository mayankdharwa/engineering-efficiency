import { createColumnHelper, type SortingState } from '@tanstack/react-table'
import { CheckIcon, EllipsisVerticalIcon, TriangleAlertIcon } from 'lucide-react'
import { useMemo } from 'react'
import { buttonVariants } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { useTimezone } from '../hooks/useAppSettings'
import {
  dayUnit,
  formatCalendarDate,
  formatCalendarWeekday,
  formatPercent,
  formatPoints,
} from '../lib/format'
import {
  calendarDaysLate,
  calendarDaysUntil,
  isoDateInTimeZone,
  parseIsoDate,
  weekdaysUntil,
} from '../lib/timezone'
import {
  isDueDateExpected,
  isProductStage,
  isProjectClosed,
  projectDoneAt,
  projectEngineeringStart,
  projectProductStart,
  projectQaStart,
  projectStageSortValue,
  isProjectCompleted,
} from '../lib/projectState'
import { ProjectStageBadge } from './ProjectStageBadge'
import { appTableFeatures } from '../lib/table'
import type { ProjectOut } from '../types'
import { DataTable, type AppColumnDef } from './DataTable'

/** Near-due chips: amber for today, sky for the next few working days. */
const DUE_TODAY_TONE = 'bg-amber-500/10 text-amber-800 dark:text-amber-400'
const DUE_SOON_TONE = 'bg-sky-500/10 text-sky-700 dark:text-sky-400'

const helper = createColumnHelper<typeof appTableFeatures, ProjectOut>()
const DEFAULT_SORTING: SortingState = [{ id: 'due_date', desc: false }]
const DONE_PERCENT_DIGITS = 1
const COMPLETE_TONE = 'text-emerald-600 dark:text-emerald-400'
const ALERT_TONE = 'text-amber-500 dark:text-amber-400'
function doneRatio(done: number, total: number): number | null {
  if (total <= 0) return null
  return done / total
}

function isPointsComplete(done: number, total: number): boolean {
  const ratio = doneRatio(done, total)
  if (ratio === null) return false
  return Number((ratio * 100).toFixed(DONE_PERCENT_DIGITS)) === 100
}

function calendarSortValue(value: string | null): number {
  const parsed = parseIsoDate(value)
  if (!parsed) return Number.POSITIVE_INFINITY
  return Date.UTC(parsed.year, parsed.month - 1, parsed.day)
}

/**
 * Product-stage and closed projects sort last; among the rest, a missing-but-expected
 * due date sorts first and any other missing one last.
 */
function dueDateSortValue(project: ProjectOut): number {
  // Closed projects' due dates are history: keep them after every open deadline.
  if (isProjectClosed(project) || isProductStage(project)) return Number.POSITIVE_INFINITY
  if (!project.target_date) {
    return isDueDateExpected(project) && !isProjectClosed(project)
      ? Number.NEGATIVE_INFINITY
      : Number.POSITIVE_INFINITY
  }
  return calendarSortValue(project.target_date)
}

/** Displayed Done percent; missing totals sort last. */
function doneSortValue(project: ProjectOut): number | undefined {
  const ratio = doneRatio(project.done_points, project.points)
  if (ratio === null || Number.isNaN(ratio)) return undefined
  return Number((ratio * 100).toFixed(DONE_PERCENT_DIGITS))
}

function ProjectDoneCell({
  done,
  total,
  state,
}: {
  done: number
  total: number
  state: string | null
}) {
  if (isPointsComplete(done, total)) {
    if (isProjectCompleted(state)) {
      return (
        <span className="inline-flex items-center justify-center gap-1 whitespace-nowrap">
          <CheckIcon className={`size-4 ${COMPLETE_TONE}`} aria-label="Complete" />
          <span className="text-muted-foreground tabular-nums">
            ({formatPoints(done)}/{formatPoints(total)})
          </span>
        </span>
      )
    }
    return (
      <span className="inline-flex items-center justify-center gap-1 whitespace-nowrap">
        <Tooltip>
          <TooltipTrigger delay={200} className={`inline-flex ${ALERT_TONE}`}>
            <TriangleAlertIcon className="size-4" aria-label="Done but not completed" />
          </TooltipTrigger>
          <TooltipContent>Points are done but the project is not Completed</TooltipContent>
        </Tooltip>
        <span className="text-muted-foreground tabular-nums">
          ({formatPoints(done)}/{formatPoints(total)})
        </span>
      </span>
    )
  }
  const ratio = doneRatio(done, total)
  const displayed =
    ratio === null || Number.isNaN(ratio) ? null : Number((ratio * 100).toFixed(DONE_PERCENT_DIGITS))
  const percent = displayed === null ? '—' : formatPercent(ratio, DONE_PERCENT_DIGITS)
  const tone =
    displayed === null
      ? 'text-muted-foreground'
      : displayed > 100
        ? 'text-destructive'
        : 'text-amber-600 dark:text-amber-400'
  const weight = displayed !== null ? 'font-bold' : 'font-normal'
  return (
    <span className="whitespace-nowrap tabular-nums">
      <span className={`${weight} ${tone}`}>{percent}</span>{' '}
      <span className="text-muted-foreground">
        ({formatPoints(done)}/{formatPoints(total)})
      </span>
    </span>
  )
}

function ProjectDueDateCell({ project }: { project: ProjectOut }) {
  const timezone = useTimezone()
  const targetDate = project.target_date
  if (isProjectClosed(project)) {
    return targetDate ? (
      <span className="tabular-nums text-muted-foreground">{formatCalendarDate(targetDate)}</span>
    ) : (
      <span className="text-muted-foreground">—</span>
    )
  }
  if (isProductStage(project)) return <span className="text-muted-foreground">—</span>
  if (!targetDate) {
    if (!isDueDateExpected(project)) return <span className="text-muted-foreground">—</span>
    return (
      <Tooltip>
        <TooltipTrigger delay={200} className={`inline-flex justify-center ${ALERT_TONE}`}>
          <TriangleAlertIcon className="size-4" aria-label="Due date is missing" />
        </TooltipTrigger>
        <TooltipContent>Due date is missing; it is expected from Dev In Progress on</TooltipContent>
      </Tooltip>
    )
  }
  const formattedDate = formatCalendarDate(targetDate)
  const chipClass =
    'inline-flex h-5 cursor-default items-center whitespace-nowrap rounded-4xl px-2 text-xs font-medium'
  const daysLate = calendarDaysLate(targetDate, timezone)
  if (daysLate !== null) {
    return (
      <Tooltip>
        <TooltipTrigger
          delay={200}
          className={`${chipClass} bg-red-800 text-white dark:bg-red-900 dark:text-red-50`}
        >
          {daysLate} {dayUnit(daysLate)} late
        </TooltipTrigger>
        <TooltipContent>{formattedDate}</TooltipContent>
      </Tooltip>
    )
  }
  const daysAway = weekdaysUntil(targetDate, timezone)
  if (daysAway !== null && daysAway < 7) {
    if (daysAway === 0) {
      return (
        <Tooltip>
          <TooltipTrigger
            delay={200}
            className={`${chipClass} ${DUE_TODAY_TONE}`}
          >
            Today
          </TooltipTrigger>
          <TooltipContent>{formattedDate}</TooltipContent>
        </Tooltip>
      )
    }
    if (daysAway === 1) {
      // A single working day away is not always tomorrow (e.g. Friday -> Monday).
      const label =
        calendarDaysUntil(targetDate, timezone) === 1
          ? 'Tomorrow'
          : formatCalendarWeekday(targetDate)
      return (
        <Tooltip>
          <TooltipTrigger
            delay={200}
            className={`${chipClass} ${DUE_SOON_TONE}`}
          >
            {label}
          </TooltipTrigger>
          <TooltipContent>{formattedDate}</TooltipContent>
        </Tooltip>
      )
    }
    if (daysAway <= 3) {
      return (
        <Tooltip>
          <TooltipTrigger
            delay={200}
            className={`${chipClass} ${DUE_SOON_TONE}`}
          >
            {formatCalendarWeekday(targetDate)}
          </TooltipTrigger>
          <TooltipContent>{formattedDate}</TooltipContent>
        </Tooltip>
      )
    }
    return (
      <Tooltip>
        <TooltipTrigger delay={200}>
          In {daysAway} Days
        </TooltipTrigger>
        <TooltipContent>{formattedDate}</TooltipContent>
      </Tooltip>
    )
  }
  return <span className="tabular-nums text-muted-foreground">{formattedDate}</span>
}

function ProjectRowMenu({
  excluded,
  onToggleExcluded,
  onSyncProject,
}: {
  excluded: boolean
  onToggleExcluded: () => void
  onSyncProject?: () => void
}) {
  return (
    <div
      className="shrink-0"
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <DropdownMenu>
        <DropdownMenuTrigger
          className={buttonVariants({ variant: 'ghost', size: 'icon-xs' })}
          aria-label="Project actions"
        >
          <EllipsisVerticalIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem onClick={onToggleExcluded}>
            {excluded ? 'Include' : 'Exclude'}
          </DropdownMenuItem>
          {onSyncProject ? (
            <DropdownMenuItem onClick={onSyncProject}>Sync project</DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

/** A local calendar day from a timestamp, or a dash; missing days sort last either way. */
function dateColumn(
  id: string,
  header: string,
  at: (project: ProjectOut) => string | null,
  timeZone: string,
): AppColumnDef<ProjectOut> {
  const day = (project: ProjectOut) => isoDateInTimeZone(at(project), timeZone)
  return helper.accessor((row) => day(row) || undefined, {
    id,
    header,
    meta: { className: 'w-24' },
    sortUndefined: 'last',
    cell: (ctx) => {
      const value = day(ctx.row.original)
      if (!value) return <span className="text-muted-foreground">—</span>
      return <span className="tabular-nums text-muted-foreground">{formatCalendarDate(value)}</span>
    },
  }) as AppColumnDef<ProjectOut>
}

function createColumns(
  onToggleExcluded: (project: ProjectOut) => void,
  onSyncProject: ((project: ProjectOut) => void) | undefined,
  timeZone: string,
): AppColumnDef<ProjectOut>[] {
  return [
    helper.accessor('name', {
      header: 'Project',
      // About a third of the table; long names truncate. The date columns share what is left.
      meta: { className: 'w-[30%] overflow-hidden' },
      cell: (ctx) => {
        const project = ctx.row.original
        return (
          <div className="flex min-w-0 items-center gap-1">
            <ProjectRowMenu
              excluded={project.excluded}
              onToggleExcluded={() => onToggleExcluded(project)}
              onSyncProject={
                onSyncProject ? () => onSyncProject(project) : undefined
              }
            />
            <span className="min-w-0 flex-1 truncate font-medium" title={ctx.getValue()}>
              {ctx.getValue()}
            </span>
          </div>
        )
      },
    }),
    helper.accessor((row) => projectStageSortValue(row), {
      id: 'stage',
      header: 'Stage',
      // Wide enough for every stage chip; a longer retired status name is truncated.
      meta: { className: 'w-48' },
      // Numeric columns sort descending first by default; start at the beginning of the pipeline.
      sortDescFirst: false,
      cell: (ctx) => <ProjectStageBadge project={ctx.row.original} />,
    }),
    helper.accessor((row) => dueDateSortValue(row), {
      id: 'due_date',
      header: 'Due Date',
      meta: { className: 'w-32' },
      cell: (ctx) => (
        <ProjectDueDateCell project={ctx.row.original} />
      ),
    }),
    dateColumn('product_start', 'Product Start', projectProductStart, timeZone),
    dateColumn('eng_start', 'Eng Start', projectEngineeringStart, timeZone),
    dateColumn('qa_start', 'QA Start', projectQaStart, timeZone),
    dateColumn('done_at', 'Done', projectDoneAt, timeZone),
    helper.accessor((row) => doneSortValue(row), {
      id: 'done_points',
      header: 'Progress',
      meta: { className: 'w-36' },
      sortUndefined: 'last',
      cell: (ctx) => (
        <ProjectDoneCell
          done={ctx.row.original.done_points}
          total={ctx.row.original.points}
          state={ctx.row.original.state}
        />
      ),
    }),
  ]
}

export function ProjectsTable({
  projects,
  selectedProjectId,
  onSelect,
  onToggleExcluded,
  onSyncProject,
  emptyMessage = 'Refresh this team to load projects.',
}: {
  projects: ProjectOut[]
  selectedProjectId: number | null
  onSelect: (project: ProjectOut) => void
  onToggleExcluded: (project: ProjectOut) => void
  onSyncProject?: (project: ProjectOut) => void
  emptyMessage?: string
}) {
  const timeZone = useTimezone()
  const columns = useMemo(
    () => createColumns(onToggleExcluded, onSyncProject, timeZone),
    [onToggleExcluded, onSyncProject, timeZone],
  )
  return (
    <TooltipProvider>
      <DataTable
        columns={columns}
        data={projects}
        centerExcept={['name', 'stage']}
        emptyMessage={emptyMessage}
        onRowClick={onSelect}
        isRowSelected={(row) => row.id === selectedProjectId}
        initialSorting={DEFAULT_SORTING}
      />
    </TooltipProvider>
  )
}
