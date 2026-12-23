import type { FilterSelection } from './filterSelection.ts'
import { isAllSelected } from './filterSelection.ts'
import { engineeringStartedAt, firstEnteredAt, STAGE_LABELS } from './projectFlow.ts'
import type { FlowStageKey, ProjectOut } from '../types.ts'

/** Filter key for a project with no Linear state. */
export const UNKNOWN_PROJECT_STATE = 'unknown'

/** Local status for projects excluded from calculations. */
export const EXCLUDED_PROJECT_STATE = 'excluded'

export function projectStateKey(state: string | null | undefined): string {
  if (!state || state.trim().length === 0) return UNKNOWN_PROJECT_STATE
  return state.trim().toLowerCase()
}

/** A project is completed when its Linear state is 'completed'. */
export function isProjectCompleted(state: string | null | undefined): boolean {
  return projectStateKey(state) === 'completed'
}

export function formatProjectState(state: string | null | undefined): string {
  const key = projectStateKey(state)
  if (key === UNKNOWN_PROJECT_STATE) return 'Unknown'
  if (key === EXCLUDED_PROJECT_STATE) return 'Excluded'
  if (key === 'started' || key === 'in progress') return 'In Progress'
  return key.charAt(0).toUpperCase() + key.slice(1)
}

/** Linear's project status label when known; otherwise the state bucket label. */
export function formatProjectStatus(
  state: string | null | undefined,
  statusName: string | null | undefined,
): string {
  const label = statusName?.trim()
  if (label) return label
  return formatProjectState(state)
}

/*
 * Stage filter. Projects are filtered by the pipeline stage of their Linear
 * status (matched by status id under Settings → Project Stages), not by
 * Linear's state type: the new statuses do not line up with the types
 * (Paused is "planned", Under Consideration is "backlog", and so on).
 */

/** Sentinel value for the "All stages" option. */
export const ALL_STAGES_KEY = '__all__'
/** A canceled project, whatever its status. */
export const CANCELED_STAGE_KEY = 'canceled'
/** A status that is not part of the pipeline, such as a retired one. */
export const OTHER_STAGE_KEY = 'other'

export interface StageFilterOption {
  value: string
  label: string
}

/** A row in the stage filter: a single option, or a group that selects all of its options. */
export interface StageFilterEntry extends StageFilterOption {
  options?: StageFilterOption[]
}

const stageOption = (stage: FlowStageKey): StageFilterOption => ({
  value: stage,
  label: STAGE_LABELS[stage],
})

/** Group keys never match a project; they stand for their options. */
export const STAGE_GROUP_PREFIX = 'group:'

/**
 * Product runs up to PRD Complete, Engineering is everything after it
 * (Paused and Intermittent Progress first, between PRD Complete and Scoped
 * for Sprint), then Completed, then the buckets outside the pipeline.
 */
export const STAGE_FILTER_ENTRIES: StageFilterEntry[] = [
  {
    value: `${STAGE_GROUP_PREFIX}product`,
    label: 'Product',
    options: (
      [
        'backlog',
        'under_consideration',
        'with_product_design',
        'prd_drafted',
        'prd_complete',
      ] as FlowStageKey[]
    ).map(stageOption),
  },
  {
    value: `${STAGE_GROUP_PREFIX}engineering`,
    label: 'Engineering',
    options: (
      [
        'paused',
        'intermittent',
        'scoped_for_sprint',
        'engineering_planning',
        'dev_in_progress',
        'ready_for_qa',
        'qa_in_progress',
        'ready_for_uat',
        'release_in_progress',
      ] as FlowStageKey[]
    ).map(stageOption),
  },
  stageOption('completed'),
  {
    value: `${STAGE_GROUP_PREFIX}other`,
    label: 'Other',
    options: [
      { value: CANCELED_STAGE_KEY, label: 'Canceled' },
      { value: OTHER_STAGE_KEY, label: 'Other statuses' },
      { value: EXCLUDED_PROJECT_STATE, label: 'Excluded' },
    ],
  },
]

/** Every selectable stage key, groups expanded. */
export const STAGE_FILTER_OPTIONS: StageFilterOption[] = STAGE_FILTER_ENTRIES.flatMap(
  (entry) => entry.options ?? [entry],
)

const OPTION_LABELS = new Map(STAGE_FILTER_OPTIONS.map((option) => [option.value, option.label]))
const GROUP_OPTIONS = new Map(
  STAGE_FILTER_ENTRIES.filter((entry) => entry.options).map((entry) => [
    entry.value,
    entry.options!.map((option) => option.value),
  ]),
)

export function isStageGroupKey(key: string): boolean {
  return key.startsWith(STAGE_GROUP_PREFIX)
}

/** The stage keys a group stands for (empty for a non-group key). */
export function stageGroupOptions(key: string): string[] {
  return GROUP_OPTIONS.get(key) ?? []
}

/** Open projects from PRD Drafted onwards: PRD Drafted, PRD Complete and all of Engineering. */
export const DEFAULT_STAGE_FILTER: ReadonlySet<string> = new Set<string>([
  'prd_drafted',
  'prd_complete',
  ...stageGroupOptions(`${STAGE_GROUP_PREFIX}engineering`),
])

/**
 * The select's checked values for a selection: the chosen stages plus every
 * group whose stages are all chosen.
 */
export function checkedStageValues(selected: ReadonlySet<string>): string[] {
  const groups = [...GROUP_OPTIONS]
    .filter(([, options]) => options.every((option) => selected.has(option)))
    .map(([group]) => group)
  return [...selected, ...groups]
}

/**
 * The selection after the select reports ``next`` (it was showing
 * ``previous``). Ticking a group adds all of its stages; unticking it
 * removes them. ``allKey`` clears the filter; a pick made while "all" is
 * showing starts a new selection with just that pick.
 */
export function nextStageSelection(
  previous: readonly string[],
  next: readonly string[],
  allKey: string,
): Set<string> {
  const before = new Set(previous)
  const after = new Set(next)
  const added = next.filter((key) => !before.has(key))
  const removed = previous.filter((key) => !after.has(key))
  if (added.includes(allKey)) return new Set()
  if (removed.includes(allKey)) {
    return new Set(added.flatMap((key) => (isStageGroupKey(key) ? stageGroupOptions(key) : [key])))
  }
  const result = new Set(next.filter((key) => !isStageGroupKey(key) && key !== allKey))
  for (const key of added.filter(isStageGroupKey)) {
    for (const option of stageGroupOptions(key)) result.add(option)
  }
  for (const key of removed.filter(isStageGroupKey)) {
    for (const option of stageGroupOptions(key)) result.delete(option)
  }
  return result
}

/** The filter bucket a project falls in. Excluded wins over its stage. */
export function projectStageKey(project: Pick<ProjectOut, 'excluded' | 'stage' | 'state'>): string {
  if (project.excluded) return EXCLUDED_PROJECT_STATE
  if (project.stage) return project.stage
  if (projectStateKey(project.state) === 'canceled') return CANCELED_STAGE_KEY
  return OTHER_STAGE_KEY
}

/** The project's real stage, ignoring Excluded: for date rules, not for filtering. */
function pipelineStageKey(project: Pick<ProjectOut, 'stage' | 'state'>): string {
  return projectStageKey({ ...project, excluded: false })
}

type StagedProject = Pick<ProjectOut, 'excluded' | 'stage' | 'state' | 'status_name'>

/**
 * The project's stage as tables show it: its pipeline stage, else Canceled
 * or Excluded, else the Linear status it is in (a retired one, say).
 */
export function formatProjectStage(project: StagedProject): string {
  const key = projectStageKey(project)
  if (key === EXCLUDED_PROJECT_STATE) return 'Excluded'
  if (project.stage && key === project.stage) return STAGE_LABELS[project.stage]
  if (key === CANCELED_STAGE_KEY) return 'Canceled'
  return formatProjectStatus(project.state, project.status_name)
}

/**
 * Chip colour for a project's stage. Product is sky: an outline for the
 * backlog statuses and PRD Drafted, filled for PRD Complete. Engineering
 * splits by what the work is doing, outline while queued and filled while
 * being worked on:
 * - paused (Paused, Intermittent Progress): brick outline
 * - build (Engineering Planning, then Dev In Progress): violet
 * - check (Scoped for Sprint, Ready for QA and Ready for UAT, then QA In
 *   Progress and Release In Progress): green
 * Completed keeps the solid primary chip.
 */
export type StageTone =
  | 'product-early'
  | 'product-late'
  | 'product-late-shell'
  | 'engineering-paused'
  | 'engineering-build-shell'
  | 'engineering-build'
  | 'engineering-check-shell'
  | 'engineering-check'
  | 'completed'
  | 'canceled'
  | 'neutral'

const PRODUCT_STAGES = new Set(stageGroupOptions(`${STAGE_GROUP_PREFIX}product`))

const ENGINEERING_TONES: Partial<Record<FlowStageKey, StageTone>> = {
  paused: 'engineering-paused',
  intermittent: 'engineering-paused',
  scoped_for_sprint: 'engineering-check-shell',
  engineering_planning: 'engineering-build-shell',
  dev_in_progress: 'engineering-build',
  ready_for_qa: 'engineering-check-shell',
  qa_in_progress: 'engineering-check',
  ready_for_uat: 'engineering-check-shell',
  release_in_progress: 'engineering-check',
}

export function projectStageTone(project: Pick<ProjectOut, 'excluded' | 'stage' | 'state'>): StageTone {
  const key = projectStageKey(project)
  if (key === 'completed') return 'completed'
  if (key === CANCELED_STAGE_KEY) return 'canceled'
  if (key === 'prd_drafted') return 'product-late-shell'
  if (PRODUCT_STAGES.has(key)) {
    return projectStateKey(project.state) === 'backlog' ? 'product-early' : 'product-late'
  }
  return ENGINEERING_TONES[key as FlowStageKey] ?? 'neutral'
}

/**
 * Eng Start for a project: when engineering started (see
 * ``engineeringStartedAt``), or null while the project is in a Product stage,
 * even if it reached In Progress under the old statuses and was moved back.
 */
export function projectEngineeringStart(
  project: Pick<ProjectOut, 'excluded' | 'stage' | 'state' | 'flow'>,
): string | null {
  if (PRODUCT_STAGES.has(pipelineStageKey(project))) return null
  return engineeringStartedAt(project.flow)
}

/** Product Start: the start of lead time (Under Consideration, or creation when it was skipped). */
export function projectProductStart(project: Pick<ProjectOut, 'flow'>): string | null {
  return project.flow?.lead_started_at ?? null
}

/**
 * QA Start: the first move into Ready for QA, or into QA In Progress for a
 * project that skipped it. Null while the project is in a Product stage.
 */
export function projectQaStart(
  project: Pick<ProjectOut, 'excluded' | 'stage' | 'state' | 'flow'>,
): string | null {
  if (PRODUCT_STAGES.has(pipelineStageKey(project))) return null
  return firstEnteredAt(project.flow, 'ready_for_qa') ?? firstEnteredAt(project.flow, 'qa_in_progress')
}

/** Done: when a completed project was completed in Linear (or reached Completed). */
export function projectDoneAt(
  project: Pick<ProjectOut, 'state' | 'completed_at' | 'flow'>,
): string | null {
  if (!isProjectCompleted(project.state)) return null
  return project.completed_at ?? project.flow?.lead_ended_at ?? null
}

/**
 * A due date is the outcome of Engineering Planning, so it is expected from
 * Dev In Progress onwards. Paused and Intermittent Progress are left out.
 */
const DUE_DATE_EXPECTED_STAGES = new Set<string>([
  'dev_in_progress',
  'ready_for_qa',
  'qa_in_progress',
  'ready_for_uat',
  'release_in_progress',
])

/** Under Consideration to PRD Complete: no engineering date applies yet. */
export function isProductStage(project: Pick<ProjectOut, 'excluded' | 'stage' | 'state'>): boolean {
  return PRODUCT_STAGES.has(pipelineStageKey(project))
}

export function isDueDateExpected(project: Pick<ProjectOut, 'excluded' | 'stage' | 'state'>): boolean {
  return DUE_DATE_EXPECTED_STAGES.has(pipelineStageKey(project))
}

/** Completed or canceled: its due date is history, not a deadline. */
export function isProjectClosed(project: Pick<ProjectOut, 'state'>): boolean {
  const key = projectStateKey(project.state)
  return key === 'completed' || key === 'canceled'
}

const STAGE_SORT_ORDER = new Map(STAGE_FILTER_OPTIONS.map((option, index) => [option.value, index]))

/** Sorts by pipeline order: product stages, engineering, completed, then the rest. */
export function projectStageSortValue(project: StagedProject): number {
  return STAGE_SORT_ORDER.get(projectStageKey(project)) ?? STAGE_SORT_ORDER.size
}

/** An empty selection means every stage. */
export function filterProjectsByStage<T extends Pick<ProjectOut, 'excluded' | 'stage' | 'state'>>(
  projects: T[],
  selected: FilterSelection,
): T[] {
  if (isAllSelected(selected)) return projects
  return projects.filter((project) => selected.has(projectStageKey(project)))
}

function sameKeys(left: readonly string[], right: ReadonlySet<string>): boolean {
  return left.length === right.size && left.every((key) => right.has(key))
}

/**
 * Trigger text for a specific (non-"all") selection: a fully chosen group
 * reads as its name, so "Product, Engineering" rather than fourteen stages.
 */
export function summarizeStageFilter(keys: readonly string[]): string {
  const chosen = new Set(keys.filter((key) => !isStageGroupKey(key)))
  if (sameKeys([...chosen], DEFAULT_STAGE_FILTER)) return 'Open, PRD Drafted onwards'
  const parts: string[] = []
  for (const entry of STAGE_FILTER_ENTRIES) {
    const options = entry.options ?? [entry]
    const picked = options.filter((option) => chosen.has(option.value))
    if (entry.options && picked.length === options.length) parts.push(entry.label)
    else parts.push(...picked.map((option) => OPTION_LABELS.get(option.value) ?? option.value))
  }
  if (parts.length <= 3) return parts.join(', ')
  return `${chosen.size} stages`
}
