import { useMutation, useQueryClient } from '@tanstack/react-query'
import { XIcon } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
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
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { api } from '../api'
import { useAppSettings } from '../hooks/useAppSettings'
import { notifySuccess } from '../lib/notify'
import { APP_SETTINGS_QUERY_KEY, queryKeys } from '../lib/queryKeys'

/** Labels match case-insensitively, so compare them in lower case. */
function labelKey(label: string): string {
  return label.trim().toLowerCase()
}

function sameLabels(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  const keys = new Set(a.map(labelKey))
  return b.every((label) => keys.has(labelKey(label)))
}

export function AdhocLabelsPanel() {
  const queryClient = useQueryClient()
  const settingsQuery = useAppSettings()
  const [labels, setLabels] = useState<string[]>([])
  const [draft, setDraft] = useState('')

  useEffect(() => {
    const data = settingsQuery.data
    if (!data) return
    setLabels(data.adhoc_labels)
  }, [settingsQuery.data])

  const saveMutation = useMutation({
    mutationFn: () => api.updateSettings({ adhoc_labels: labels }),
    onSuccess: (data) => {
      notifySuccess('Adhoc labels saved.')
      setLabels(data.adhoc_labels)
      queryClient.invalidateQueries({ queryKey: APP_SETTINGS_QUERY_KEY })
      queryClient.invalidateQueries({ queryKey: queryKeys.allStats })
      queryClient.invalidateQueries({ queryKey: queryKeys.allAnalytics })
    },
  })

  const trimmedDraft = draft.trim()
  const isDuplicate = labels.some((label) => labelKey(label) === labelKey(trimmedDraft))
  const canAdd = trimmedDraft.length > 0 && !isDuplicate
  const isUnchanged = sameLabels(labels, settingsQuery.data?.adhoc_labels ?? [])

  const addLabel = (event: FormEvent) => {
    event.preventDefault()
    if (!canAdd) return
    setLabels((current) => [...current, trimmedDraft])
    setDraft('')
  }

  const removeLabel = (label: string) => {
    setLabels((current) => current.filter((item) => item !== label))
  }

  return (
    <Card>
      <CardHeader className="border-b">
        <CardTitle>Adhoc labels</CardTitle>
        <CardDescription>
          Issues with any of these labels, on the issue or its project, count as adhoc.
          Applies to all teams; finalized cycles keep their numbers.
        </CardDescription>
      </CardHeader>
      <CardContent className="gap-4">
        {settingsQuery.isLoading ? (
          <div className="space-y-3">
            <div className="flex gap-2">
              <Skeleton className="h-5 w-16" />
              <Skeleton className="h-5 w-20" />
            </div>
            <Skeleton className="h-9 w-full max-w-md" />
          </div>
        ) : settingsQuery.isError ? (
          <p className="text-sm text-destructive">{settingsQuery.error.message}</p>
        ) : (
          <div className="space-y-4">
            <ul className="flex flex-wrap gap-2" aria-label="Adhoc labels">
              {labels.map((label) => {
                const isLast = labels.length <= 1
                return (
                  <li key={labelKey(label)}>
                    <Badge variant="secondary" className="h-6 gap-1 pr-1 text-sm">
                      {label}
                      <button
                        type="button"
                        className="rounded-sm p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
                        aria-label={`Remove ${label}`}
                        title={isLast ? 'At least one label is required' : `Remove ${label}`}
                        disabled={isLast || saveMutation.isPending}
                        onClick={() => removeLabel(label)}
                      >
                        <XIcon className="size-3" />
                      </button>
                    </Badge>
                  </li>
                )
              })}
            </ul>
            <form className="space-y-2" onSubmit={addLabel}>
              <Label htmlFor="adhoc-label-input">Add a label</Label>
              <div className="flex max-w-md gap-2">
                <Input
                  id="adhoc-label-input"
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  placeholder="e.g. Unplanned"
                  aria-invalid={isDuplicate || undefined}
                  disabled={saveMutation.isPending}
                />
                <Button
                  type="submit"
                  variant="outline"
                  disabled={!canAdd || saveMutation.isPending}
                >
                  Add
                </Button>
              </div>
              {isDuplicate && (
                <p className="text-xs text-destructive">That label is already in the list.</p>
              )}
            </form>
          </div>
        )}
      </CardContent>
      {settingsQuery.data && (
        <CardFooter className="justify-end">
          <Button
            type="button"
            className="min-w-32"
            disabled={saveMutation.isPending || isUnchanged || labels.length === 0}
            onClick={() => saveMutation.mutate()}
          >
            {saveMutation.isPending ? 'Saving…' : 'Save'}
          </Button>
        </CardFooter>
      )}
    </Card>
  )
}
