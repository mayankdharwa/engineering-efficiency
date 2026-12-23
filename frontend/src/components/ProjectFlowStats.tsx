import { STAGE_LABELS, STAGE_METRICS, formatDays, type FlowSummaries } from '../lib/projectFlow'
import { StatCard } from './StatCard'

function countLabel(n: number, unit: string): string {
  return `${n} ${unit}${n === 1 ? '' : 's'}`
}

/**
 * Headline delivery-flow figures. Stage tiles are medians over projects that
 * have left the stage; lead time is the median over completed projects.
 */
export function ProjectFlowStats({ summaries }: { summaries: FlowSummaries }) {
  const { stages, uat, lead } = summaries
  return (
    <div className="flex flex-col gap-2">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {STAGE_METRICS.map((metric) => {
          const summary = stages[metric.key]
          return (
            <StatCard
              key={metric.key}
              label={metric.label}
              value={formatDays(summary.median)}
              hint={`${STAGE_LABELS[metric.stage]} · ${countLabel(summary.n, 'project')}`}
            />
          )
        })}
        <StatCard
          label="UAT Loop"
          value={uat.mean === null ? '—' : uat.mean.toFixed(1)}
          hint={`Sends back per project · ${uat.n} reached UAT`}
        />
        <StatCard
          label="Lead Time"
          value={formatDays(lead.lead.median)}
          hint={
            lead.lead.n === 0
              ? 'No completed projects yet'
              : `Active ${formatDays(lead.active)} · passive ${formatDays(lead.passive)}`
          }
        />
      </div>
      <p className="text-xs text-muted-foreground">
        Medians in calendar days, over projects at PRD Drafted or later. A stage counts once a
        project has left it; lead time counts completed projects.
      </p>
    </div>
  )
}
