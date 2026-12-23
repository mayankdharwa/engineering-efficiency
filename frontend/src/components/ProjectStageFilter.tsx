import { Fragment } from 'react'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  ALL_STAGES_KEY,
  STAGE_FILTER_ENTRIES,
  checkedStageValues,
  nextStageSelection,
  summarizeStageFilter,
} from '../lib/projectState'

const ALL_LABEL = 'All stages'

const ITEMS = [
  { value: ALL_STAGES_KEY, label: ALL_LABEL },
  ...STAGE_FILTER_ENTRIES.flatMap((entry) => [entry, ...(entry.options ?? [])]),
]

/**
 * The Projects page's one stage filter. Every card with a project list
 * reads from it. Ticking a group (Product, Engineering, Other) picks all
 * of its stages; each stage can also be picked on its own. An empty
 * selection means "All stages".
 */
export function ProjectStageFilter({
  selected,
  onChange,
  id = 'project-stage-filter',
}: {
  selected: Set<string>
  onChange: (next: Set<string>) => void
  id?: string
}) {
  const value = selected.size === 0 ? [ALL_STAGES_KEY] : checkedStageValues(selected)

  return (
    <Select
      multiple
      items={ITEMS}
      value={value}
      onValueChange={(next: string[]) =>
        onChange(nextStageSelection(value, next, ALL_STAGES_KEY))
      }
    >
      <SelectTrigger id={id} className="w-full" aria-label="Stage">
        <SelectValue>
          {() => (selected.size === 0 ? ALL_LABEL : summarizeStageFilter([...selected]))}
        </SelectValue>
      </SelectTrigger>
      {/* Open below the trigger, so the list always starts at the top. */}
      <SelectContent alignItemWithTrigger={false} align="start">
        <SelectItem value={ALL_STAGES_KEY}>{ALL_LABEL}</SelectItem>
        {STAGE_FILTER_ENTRIES.map((entry) => {
          if (!entry.options) {
            return (
              <Fragment key={entry.value}>
                <SelectSeparator />
                <SelectItem value={entry.value} className="font-medium">
                  {entry.label}
                </SelectItem>
              </Fragment>
            )
          }
          const picked = entry.options.filter((option) => selected.has(option.value)).length
          const partial = picked > 0 && picked < entry.options.length
          return (
            <Fragment key={entry.value}>
              <SelectSeparator />
              <SelectItem value={entry.value} className="font-medium">
                {entry.label}
                {partial ? (
                  <span className="font-normal text-muted-foreground tabular-nums">
                    {picked}/{entry.options.length}
                  </span>
                ) : null}
              </SelectItem>
              {entry.options.map((option) => (
                <SelectItem key={option.value} value={option.value} className="pl-6">
                  {option.label}
                </SelectItem>
              ))}
            </Fragment>
          )
        })}
      </SelectContent>
    </Select>
  )
}
