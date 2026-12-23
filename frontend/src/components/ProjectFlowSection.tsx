import { DownloadIcon } from 'lucide-react'
import { useMemo } from 'react'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { useTimezone } from '../hooks/useAppSettings'
import {
  SLOW_MIN_SAMPLE,
  flowCsv,
  timelineRows,
  withFlow,
  type FlowSummaries,
} from '../lib/projectFlow'
import type { ProjectOut } from '../types'
import { ProjectFlowTable } from './ProjectFlowTable'
import { ProjectFlowTimeline } from './ProjectFlowTimeline'

function downloadCsv(projects: ProjectOut[]) {
  const blob = new Blob([flowCsv(projects)], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = 'delivery-flow.csv'
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

/** One bar per project at PRD Drafted or later, split into the stages it passed through. */
export function ProjectFlowTimelineSection({
  projects,
  now,
  onSelect,
}: {
  projects: ProjectOut[]
  now: number
  onSelect: (project: ProjectOut) => void
}) {
  const timeZone = useTimezone()
  const rows = useMemo(() => timelineRows(projects, now), [projects, now])

  return (
    <Card>
      <CardHeader className="border-b">
        <CardTitle>Stage timeline</CardTitle>
        <CardDescription>
          Each line runs from S, the start of lead time (Under Consideration), to Completed,
          or to today for an open project, coloured by the kind of stage: product is Under Consideration to PRD
          Drafted, waiting is PRD Complete, Ready for QA and Ready for UAT, engineering is
          Scoped for Sprint to Release, and passive is Paused or Intermittent Progress. D is
          the current due date and open dots are earlier ones; a dotted line above the row
          marks a due date that was pulled in. A dashed line runs from today to a due date
          still ahead. A start far earlier than the rest is cut at the left edge and labelled
          there; Show full range brings it back. Select a line to open the project.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ProjectFlowTimeline rows={rows} timeZone={timeZone} onSelect={onSelect} />
      </CardContent>
    </Card>
  )
}

/** Per-project stage durations, UAT loops and lead time, with CSV export. */
export function ProjectFlowTableSection({
  projects,
  summaries,
  selectedProjectId,
  onSelect,
}: {
  projects: ProjectOut[]
  summaries: FlowSummaries
  selectedProjectId: number | null
  onSelect: (project: ProjectOut) => void
}) {
  const flowProjects = useMemo(() => withFlow(projects), [projects])

  return (
    <Card>
      <CardHeader className="border-b">
        <CardTitle>Stage durations</CardTitle>
        <CardDescription>
          Calendar days in each stage, added up over every visit (“×2” is two visits). A “+”
          means the project is still in that stage. Amber marks a value slower than 9 in 10
          projects that finished the stage, once {SLOW_MIN_SAMPLE} have.
        </CardDescription>
        <CardAction>
          <Button
            variant="outline"
            disabled={flowProjects.length === 0}
            onClick={() => downloadCsv(flowProjects)}
          >
            <DownloadIcon />
            CSV
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        <ProjectFlowTable
          projects={flowProjects}
          summaries={summaries.stages}
          lead={summaries.lead.lead}
          selectedProjectId={selectedProjectId}
          onSelect={onSelect}
        />
      </CardContent>
    </Card>
  )
}
