import { cn } from 'cn'
import { Badge } from '@/components/ui/badge'
import { formatProjectStage, projectStageTone, type StageTone } from '../lib/projectState'
import type { ProjectOut } from '../types'

/*
 * Product is sky; Engineering is violet while building and green while
 * checking and shipping, with brick for paused work; Completed is the solid
 * primary chip. Outline means queued, filled means being worked on. Sky,
 * violet, green and brick pass the palette checks together, and text stays
 * at 4.5:1 or more on the card in both modes.
 */
const TONE_CLASSES: Record<StageTone, string> = {
  'product-early': 'border-sky-600/50 text-sky-700 dark:border-sky-400/50 dark:text-sky-300',
  'product-late': 'bg-sky-600/15 text-sky-800 dark:bg-sky-400/20 dark:text-sky-200',
  'product-late-shell': 'border-sky-600/50 text-sky-800 dark:border-sky-400/50 dark:text-sky-200',
  'engineering-paused':
    'border-orange-700/50 text-orange-800 dark:border-orange-400/50 dark:text-orange-300',
  'engineering-build-shell':
    'border-violet-600/50 text-violet-700 dark:border-violet-400/50 dark:text-violet-300',
  'engineering-build': 'bg-violet-600/15 text-violet-800 dark:bg-violet-400/20 dark:text-violet-200',
  'engineering-check-shell':
    'border-emerald-600/50 text-emerald-700 dark:border-emerald-400/50 dark:text-emerald-400',
  'engineering-check':
    'bg-emerald-600/15 text-emerald-800 dark:bg-emerald-400/20 dark:text-emerald-200',
  completed: 'bg-primary text-primary-foreground',
  canceled: 'bg-muted text-muted-foreground',
  neutral: 'border-border text-muted-foreground',
}

/** A project's stage as a chip, coloured by side (Product or Engineering) and Linear category. */
export function ProjectStageBadge({
  project,
}: {
  project: Pick<ProjectOut, 'excluded' | 'stage' | 'state' | 'status_name'>
}) {
  const label = formatProjectStage(project)
  return (
    <Badge
      variant="outline"
      title={label}
      className={cn('max-w-full border', TONE_CLASSES[projectStageTone(project)])}
    >
      <span className="truncate">{label}</span>
    </Badge>
  )
}
