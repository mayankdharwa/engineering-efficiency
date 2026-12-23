import { useMemo } from 'react'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { STAGE_LABELS, formatDays, waitingByStage } from '../lib/projectFlow'
import type { ProjectOut } from '../types'

/** Projects sitting in PRD Complete, Ready for QA or Ready for UAT right now. */
export function ProjectWaitingSection({
  projects,
  now,
  selectedProjectId,
  onSelect,
}: {
  projects: ProjectOut[]
  now: number
  selectedProjectId: number | null
  onSelect: (project: ProjectOut) => void
}) {
  const columns = useMemo(() => waitingByStage(projects, now), [projects, now])

  return (
    <Card>
      <CardHeader className="border-b">
        <CardTitle>Waiting now</CardTitle>
        <CardDescription>
          Projects in a waiting stage today, longest wait first. Days are calendar days in the
          current stage.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="grid gap-6 md:grid-cols-3">
          {columns.map(({ stage, items }) => (
            <section key={stage} className="flex min-w-0 flex-col gap-2">
              <h3 className="flex items-baseline justify-between text-sm font-medium">
                {STAGE_LABELS[stage]}
                <span className="text-xs font-normal text-muted-foreground tabular-nums">
                  {items.length}
                </span>
              </h3>
              {items.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nothing waiting.</p>
              ) : (
                <ul className="divide-y border-t">
                  {items.map((item) => (
                    <li key={item.project.id}>
                      <button
                        type="button"
                        onClick={() => onSelect(item.project)}
                        aria-pressed={item.project.id === selectedProjectId}
                        className="flex w-full items-center gap-3 py-2 text-left text-sm hover:bg-muted/50 aria-pressed:bg-muted"
                      >
                        <span className="min-w-0 flex-1 truncate" title={item.project.name}>
                          {item.project.name}
                        </span>
                        <span className="shrink-0 tabular-nums">{formatDays(item.days)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </div>
      </CardContent>
    </Card>
  )
}
