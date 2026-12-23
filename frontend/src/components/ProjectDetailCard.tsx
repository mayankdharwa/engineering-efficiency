import { useState } from 'react'
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { useTimezone } from '../hooks/useAppSettings'
import { formatDate, formatMoney, formatPoints } from '../lib/format'
import {
  FLOW_ROLE_COLORS,
  daysBetween,
  formatDays,
  segmentLabel,
  stageRole,
} from '../lib/projectFlow'
import type { ProjectFlowOut, ProjectOut } from '../types'
import { IssuesTable } from './IssuesTable'

/** Every status the project has been in, oldest first, with time spent. */
function StageHistory({ flow }: { flow: ProjectFlowOut }) {
  const timeZone = useTimezone()
  const now = Date.now()
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">Stage history</h3>
      <p className="text-xs text-muted-foreground tabular-nums">
        Lead time {formatDays(flow.lead_days)}
        {flow.lead_ongoing ? ' so far' : ''} · active {formatDays(flow.active_days)} ·
        passive {formatDays(flow.passive_days)} · UAT loops {flow.uat_loops}
        {flow.lead_started_at
          ? ` · started ${formatDate(flow.lead_started_at, timeZone)}`
          : ''}
      </p>
      <ol className="divide-y rounded-lg border text-sm">
        {flow.segments.map((segment, index) => (
          <li
            key={`${segment.started_at}-${index}`}
            className="flex items-center gap-3 px-3 py-1.5"
          >
            <span
              className="inline-block size-2.5 shrink-0 rounded-full"
              style={{
                backgroundColor: FLOW_ROLE_COLORS[stageRole(segment.stage)],
                boxShadow: 'inset 0 0 0 1px var(--flow-outline)',
              }}
            />
            <span className="min-w-0 flex-1 truncate">
              {segmentLabel(segment)}
              {segment.stage === null && (
                <span className="ml-1 text-xs text-muted-foreground">(old status)</span>
              )}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              {formatDate(segment.started_at, timeZone)} →{' '}
              {segment.ongoing ? 'now' : formatDate(segment.ended_at, timeZone)}
            </span>
            <span className="w-14 shrink-0 text-right tabular-nums">
              {formatDays(
                daysBetween(segment.started_at, segment.ongoing ? now : segment.ended_at),
              )}
            </span>
          </li>
        ))}
      </ol>
    </section>
  )
}

/** Issues for the selected project, with its own show-done toggle. */
export function ProjectDetailCard({ project }: { project: ProjectOut }) {
  const [showDone, setShowDone] = useState(true)

  return (
    <Card>
      <CardHeader className="border-b">
        <CardTitle>{project.name}</CardTitle>
        <CardDescription>
          {formatPoints(project.points)} pts · {formatMoney(project.cost, project.currency)}
          {project.unestimated_issues > 0
            ? ` · ${project.unestimated_issues} unestimated`
            : null}
        </CardDescription>
        <CardAction>
          <Label className="font-normal text-muted-foreground">
            Show done
            <Switch checked={showDone} onCheckedChange={setShowDone} />
          </Label>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        {project.flow && project.flow.segments.length > 0 && (
          <StageHistory flow={project.flow} />
        )}
        <IssuesTable
          issues={project.issues}
          showDone={showDone}
          showProject={false}
          emptyMessage="No issues in this project."
        />
      </CardContent>
    </Card>
  )
}
