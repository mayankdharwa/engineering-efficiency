import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { api } from '../api'
import { notifySuccess } from '../lib/notify'
import { queryKeys } from '../lib/queryKeys'
import type { FlowStageKey, ProjectStageOut } from '../types'
import { OptionSelect } from './OptionSelect'

const BY_NAME = '__by_name__'

/** Saved choice per stage; ``BY_NAME`` means "match by name". */
type Draft = Partial<Record<FlowStageKey, string>>

function initialDraft(stages: ProjectStageOut[]): Draft {
  return Object.fromEntries(
    stages.map((stage) => [
      stage.key,
      stage.matched_by === 'saved' && stage.status_id ? stage.status_id : BY_NAME,
    ]),
  )
}

export function ProjectStagesPanel() {
  const queryClient = useQueryClient()
  const stagesQuery = useQuery({
    queryKey: queryKeys.projectStages,
    queryFn: api.getProjectStages,
  })
  const [draft, setDraft] = useState<Draft>({})

  useEffect(() => {
    if (stagesQuery.data) setDraft(initialDraft(stagesQuery.data.stages))
  }, [stagesQuery.data])

  const saved = useMemo(
    () => (stagesQuery.data ? initialDraft(stagesQuery.data.stages) : {}),
    [stagesQuery.data],
  )
  const changed = (Object.keys(draft) as FlowStageKey[]).filter(
    (key) => draft[key] !== saved[key],
  )

  const saveMutation = useMutation({
    mutationFn: () =>
      api.updateProjectStages({
        stages: Object.fromEntries(
          changed.map((key) => [key, draft[key] === BY_NAME ? null : (draft[key] ?? null)]),
        ),
      }),
    onSuccess: (data) => {
      notifySuccess('Project stages saved.')
      queryClient.setQueryData(queryKeys.projectStages, data)
      queryClient.invalidateQueries({ queryKey: ['projects'] })
    },
  })

  const statusItems = useMemo(
    () => [
      { value: BY_NAME, label: 'Match by name' },
      ...(stagesQuery.data?.statuses ?? []).map((status) => ({
        value: status.id,
        label: status.name,
      })),
    ],
    [stagesQuery.data],
  )

  return (
    <Card>
      <CardHeader className="border-b">
        <CardTitle>Project stages</CardTitle>
        <CardDescription>
          The Linear project status behind each delivery-flow stage. Stages are matched to
          statuses by name until you pick one here; the choice is kept by status id, so
          renaming a status in Linear does not break it. Statuses load with each project
          refresh. Projects at PRD Drafted or later, Paused or Intermittent Progress get their
          issues and stage history downloaded.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {stagesQuery.isLoading ? (
          <div className="space-y-2">
            {Array.from({ length: 6 }).map((_, index) => (
              <Skeleton key={index} className="h-8 w-full" />
            ))}
          </div>
        ) : stagesQuery.isError ? (
          <p className="text-sm text-destructive">{stagesQuery.error.message}</p>
        ) : stagesQuery.data && stagesQuery.data.statuses.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No Linear project statuses yet. Refresh a team on the Projects page to load them.
          </p>
        ) : (
          <ul className="divide-y">
            {stagesQuery.data?.stages.map((stage) => (
              <li key={stage.key} className="flex flex-wrap items-center gap-3 py-2">
                <div className="min-w-48 flex-1">
                  <p className="text-sm font-medium">{stage.label}</p>
                  <div className="mt-0.5 flex flex-wrap gap-1">
                    {stage.metric_label && (
                      <Badge variant="secondary">{stage.metric_label}</Badge>
                    )}
                    {stage.passive && <Badge variant="outline">Passive time</Badge>}
                  </div>
                </div>
                <div className="w-64">
                  <OptionSelect
                    items={statusItems}
                    value={draft[stage.key] ?? BY_NAME}
                    onValueChange={(value) =>
                      setDraft((current) => ({ ...current, [stage.key]: value }))
                    }
                    aria-label={`Linear status for ${stage.label}`}
                    disabled={saveMutation.isPending}
                  />
                </div>
                <p className="w-48 text-xs text-muted-foreground">
                  {stage.status_name
                    ? stage.matched_by === 'saved'
                      ? `Uses ${stage.status_name}`
                      : `Matched: ${stage.status_name}`
                    : 'No matching status'}
                </p>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
      {stagesQuery.data && stagesQuery.data.statuses.length > 0 && (
        <CardFooter className="justify-end">
          <Button
            type="button"
            className="min-w-32"
            disabled={saveMutation.isPending || changed.length === 0}
            onClick={() => saveMutation.mutate()}
          >
            {saveMutation.isPending ? 'Saving…' : 'Save'}
          </Button>
        </CardFooter>
      )}
    </Card>
  )
}
