import { createColumnHelper, type SortingState } from '@tanstack/react-table'
import { cn } from 'cn'
import { useMemo } from 'react'
import {
  STAGE_METRICS,
  formatDays,
  isSlow,
  stageTime,
  type Summary,
} from '../lib/projectFlow'
import { appTableFeatures } from '../lib/table'
import type { ProjectFlowOut, ProjectOut } from '../types'
import { DataTable, type AppColumnDef } from './DataTable'

type FlowProject = ProjectOut & { flow: ProjectFlowOut }

const helper = createColumnHelper<typeof appTableFeatures, FlowProject>()
const DEFAULT_SORTING: SortingState = [{ id: 'lead', desc: true }]
/** Same amber as the warning tone in the projects table. */
const SLOW_TONE = 'font-bold text-amber-600 dark:text-amber-400'

function DaysCell({
  days,
  visits,
  ongoing,
  summary,
}: {
  days: number | null
  visits?: number
  ongoing?: boolean
  summary?: Summary
}) {
  if (days === null) return <span className="text-muted-foreground">—</span>
  const high = isSlow(days, summary)
  return (
    <span
      className="tabular-nums"
      title={[
        ongoing ? 'Still in this stage; counts up to now' : null,
        high ? 'Slower than 9 in 10 projects that finished this stage' : null,
      ]
        .filter(Boolean)
        .join(' · ') || undefined}
    >
      <span className={cn(high && SLOW_TONE)}>{formatDays(days)}</span>
      {ongoing ? <span className="text-muted-foreground">+</span> : null}
      {visits && visits > 1 ? (
        <span className="ml-1 text-xs text-muted-foreground">×{visits}</span>
      ) : null}
    </span>
  )
}

function createColumns(
  summaries: Record<string, Summary>,
  lead: Summary,
): AppColumnDef<FlowProject>[] {
  return [
    helper.accessor('name', {
      header: 'Project',
      meta: { className: 'w-[18%]' },
      cell: (ctx) => (
        <span className="block truncate font-medium" title={ctx.getValue()}>
          {ctx.getValue()}
        </span>
      ),
    }),
    ...STAGE_METRICS.map((metric) =>
      helper.accessor((row) => stageTime(row.flow, metric.stage)?.days, {
        id: metric.key,
        header: metric.label,
        sortUndefined: 'last',
        cell: (ctx) => {
          const time = stageTime(ctx.row.original.flow, metric.stage)
          return (
            <DaysCell
              days={time?.days ?? null}
              visits={time?.visits}
              ongoing={time?.ongoing}
              summary={summaries[metric.key]}
            />
          )
        },
      }),
    ),
    helper.accessor((row) => row.flow.uat_loops, {
      id: 'uat_loops',
      header: 'UAT Loop',
      cell: (ctx) => {
        const reached = stageTime(ctx.row.original.flow, 'ready_for_uat') !== null
        if (!reached) return <span className="text-muted-foreground">—</span>
        const loops = ctx.getValue()
        return (
          <span className={cn('tabular-nums', loops > 0 && 'font-semibold')}>{loops}</span>
        )
      },
    }),
    helper.accessor((row) => row.flow.lead_days ?? undefined, {
      id: 'lead',
      header: 'Lead Time',
      sortUndefined: 'last',
      cell: (ctx) => {
        const { flow } = ctx.row.original
        return (
          <DaysCell
            days={flow.lead_days}
            ongoing={flow.lead_ongoing}
            summary={flow.lead_ongoing ? undefined : lead}
          />
        )
      },
    }),
    helper.accessor((row) => row.flow.active_days ?? undefined, {
      id: 'active',
      header: 'Active',
      sortUndefined: 'last',
      cell: (ctx) => <DaysCell days={ctx.row.original.flow.active_days} />,
    }),
    helper.accessor((row) => row.flow.passive_days ?? undefined, {
      id: 'passive',
      header: 'Passive',
      sortUndefined: 'last',
      cell: (ctx) => <DaysCell days={ctx.row.original.flow.passive_days} />,
    }),
  ]
}

export function ProjectFlowTable({
  projects,
  summaries,
  lead,
  selectedProjectId,
  onSelect,
}: {
  projects: FlowProject[]
  summaries: Record<string, Summary>
  lead: Summary
  selectedProjectId: number | null
  onSelect: (project: ProjectOut) => void
}) {
  const columns = useMemo(() => createColumns(summaries, lead), [summaries, lead])
  return (
    <DataTable
      columns={columns}
      data={projects}
      centerExcept={['name']}
      emptyMessage="No projects with stage history in this view."
      onRowClick={onSelect}
      isRowSelected={(row) => row.id === selectedProjectId}
      initialSorting={DEFAULT_SORTING}
    />
  )
}
