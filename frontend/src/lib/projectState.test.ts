import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { ProjectOut } from '../types.ts'
import {
  DEFAULT_STAGE_FILTER,
  checkedStageValues,
  filterProjectsByStage,
  formatProjectStage,
  isDueDateExpected,
  isProductStage,
  projectDoneAt,
  projectEngineeringStart,
  projectProductStart,
  projectQaStart,
  nextStageSelection,
  projectStageKey,
  projectStageSortValue,
  projectStageTone,
  summarizeStageFilter,
} from './projectState.ts'

function project(partial: Partial<ProjectOut>): ProjectOut {
  return { excluded: false, stage: null, state: 'started', ...partial } as ProjectOut
}

describe('projectStageKey', () => {
  it('uses the pipeline stage, not the Linear state type', () => {
    // Paused is a "planned" status in Linear; it still files under Paused.
    assert.equal(projectStageKey(project({ stage: 'paused', state: 'planned' })), 'paused')
    assert.equal(projectStageKey(project({ stage: 'prd_drafted', state: 'planned' })), 'prd_drafted')
  })

  it('puts excluded, canceled and unmapped statuses in their own buckets', () => {
    assert.equal(projectStageKey(project({ excluded: true, stage: 'completed' })), 'excluded')
    assert.equal(projectStageKey(project({ state: 'canceled' })), 'canceled')
    assert.equal(projectStageKey(project({ state: 'planned' })), 'other')
  })
})

describe('filterProjectsByStage', () => {
  const projects = [
    project({ id: 1, stage: 'backlog', state: 'backlog' }),
    project({ id: 2, stage: 'prd_complete', state: 'planned' }),
    project({ id: 3, stage: 'paused', state: 'planned' }),
    project({ id: 4, stage: 'completed', state: 'completed' }),
    project({ id: 5, stage: 'intermittent', state: 'started' }),
  ]

  it('defaults to open projects from PRD Drafted onwards', () => {
    assert.deepEqual(
      filterProjectsByStage(projects, DEFAULT_STAGE_FILTER).map((item) => item.id),
      [2, 3, 5],
    )
  })

  it('treats an empty selection as every stage', () => {
    assert.equal(filterProjectsByStage(projects, new Set()).length, projects.length)
  })
})

const PRODUCT = ['backlog', 'under_consideration', 'with_product_design', 'prd_drafted', 'prd_complete']
const ALL = '__all__'

describe('nextStageSelection', () => {
  it('ticking a group picks all of its stages', () => {
    const next = nextStageSelection(['completed'], ['completed', 'group:product'], ALL)
    assert.deepEqual([...next].sort(), ['completed', ...PRODUCT].sort())
  })

  it('unticking a group drops all of its stages', () => {
    const previous = checkedStageValues(new Set([...PRODUCT, 'completed']))
    const next = nextStageSelection(
      previous,
      previous.filter((key) => key !== 'group:product'),
      ALL,
    )
    assert.deepEqual([...next], ['completed'])
  })

  it('unticking one stage of a full group keeps the rest', () => {
    const previous = checkedStageValues(new Set(PRODUCT))
    assert.ok(previous.includes('group:product'))
    const next = nextStageSelection(
      previous,
      previous.filter((key) => key !== 'backlog'),
      ALL,
    )
    assert.deepEqual([...next].sort(), PRODUCT.filter((key) => key !== 'backlog').sort())
    assert.ok(!checkedStageValues(next).includes('group:product'))
  })

  it('"All stages" clears; a pick while all is showing starts fresh', () => {
    assert.equal(nextStageSelection(['paused'], ['paused', ALL], ALL).size, 0)
    const next = nextStageSelection([ALL], [ALL, 'group:product'], ALL)
    assert.deepEqual([...next].sort(), [...PRODUCT].sort())
  })
})

describe('summarizeStageFilter', () => {
  it('names the default, whole groups, short picks, then counts', () => {
    assert.equal(summarizeStageFilter([...DEFAULT_STAGE_FILTER]), 'Open, PRD Drafted onwards')
    assert.equal(summarizeStageFilter([...PRODUCT, 'completed']), 'Product, Completed')
    assert.equal(summarizeStageFilter(['completed', 'canceled']), 'Completed, Canceled')
    assert.equal(
      summarizeStageFilter(['backlog', 'prd_drafted', 'paused', 'completed']),
      '4 stages',
    )
  })
})

describe('formatProjectStage', () => {
  it('names the stage, then Canceled or Excluded, then the Linear status', () => {
    assert.equal(formatProjectStage(project({ stage: 'prd_complete', status_name: 'PRD Complete' })), 'PRD Complete')
    assert.equal(formatProjectStage(project({ stage: 'paused', excluded: true })), 'Excluded')
    assert.equal(formatProjectStage(project({ state: 'canceled', status_name: 'Canceled' })), 'Canceled')
    assert.equal(formatProjectStage(project({ status_name: 'In Progress (old)' })), 'In Progress (old)')
  })

  it('sorts in pipeline order', () => {
    const order = [
      project({ stage: 'completed' }),
      project({ status_name: 'Old' }),
      project({ stage: 'dev_in_progress' }),
      project({ stage: 'paused' }),
      project({ stage: 'prd_complete' }),
      project({ stage: 'under_consideration' }),
    ].sort((a, b) => projectStageSortValue(a) - projectStageSortValue(b))
    assert.deepEqual(
      order.map((item) => formatProjectStage(item)),
      ['Under Consideration', 'PRD Complete', 'Paused', 'Dev In Progress', 'Completed', 'Old'],
    )
  })
})

describe('projectStageTone', () => {
  const tone = (stage: ProjectOut['stage'], state: string) => projectStageTone(project({ stage, state }))

  it('gives each stage its chip colour', () => {
    assert.equal(tone('backlog', 'backlog'), 'product-early')
    assert.equal(tone('under_consideration', 'backlog'), 'product-early')
    assert.equal(tone('with_product_design', 'backlog'), 'product-early')
    assert.equal(tone('prd_drafted', 'planned'), 'product-late-shell')
    assert.equal(tone('prd_complete', 'planned'), 'product-late')
    assert.equal(tone('paused', 'planned'), 'engineering-paused')
    assert.equal(tone('intermittent', 'started'), 'engineering-paused')
    assert.equal(tone('engineering_planning', 'started'), 'engineering-build-shell')
    assert.equal(tone('dev_in_progress', 'started'), 'engineering-build')
    assert.equal(tone('scoped_for_sprint', 'planned'), 'engineering-check-shell')
    assert.equal(tone('ready_for_qa', 'started'), 'engineering-check-shell')
    assert.equal(tone('ready_for_uat', 'started'), 'engineering-check-shell')
    assert.equal(tone('qa_in_progress', 'started'), 'engineering-check')
    assert.equal(tone('release_in_progress', 'started'), 'engineering-check')
  })

  it('keeps Completed, Canceled and the rest apart', () => {
    assert.equal(tone('completed', 'completed'), 'completed')
    assert.equal(tone(null, 'canceled'), 'canceled')
    assert.equal(tone(null, 'started'), 'neutral')
    assert.equal(projectStageTone(project({ stage: 'dev_in_progress', excluded: true })), 'neutral')
  })
})

describe('projectEngineeringStart', () => {
  const flow = { segments: [{ stage: 'dev_in_progress', started_at: '2026-12-07T00:00:00Z' }] } as ProjectOut['flow']

  it('hides the date while the project is back in a Product stage', () => {
    assert.equal(projectEngineeringStart(project({ stage: 'prd_drafted', state: 'planned', flow })), null)
    assert.equal(projectEngineeringStart(project({ stage: 'paused', state: 'planned', flow })), '2026-12-07T00:00:00Z')
  })
})

describe('project milestone dates', () => {
  const seg = (stage: string, started_at: string) => ({ stage, started_at })
  const flow = {
    lead_started_at: '2026-11-01T00:00:00Z',
    lead_ended_at: '2026-12-20T00:00:00Z',
    segments: [
      seg('qa_in_progress', '2026-12-05T00:00:00Z'),
      seg('ready_for_qa', '2026-12-03T00:00:00Z'),
      seg('ready_for_qa', '2026-12-10T00:00:00Z'),
    ],
  } as unknown as ProjectOut['flow']

  it('takes Product Start from the lead time start', () => {
    assert.equal(projectProductStart(project({ flow })), '2026-11-01T00:00:00Z')
    assert.equal(projectProductStart(project({ flow: null })), null)
  })

  it('takes the first move into Ready for QA, else QA In Progress', () => {
    assert.equal(projectQaStart(project({ stage: 'ready_for_uat', flow })), '2026-12-03T00:00:00Z')
    const skipped = { segments: [seg('qa_in_progress', '2026-12-05T00:00:00Z')] } as unknown as ProjectOut['flow']
    assert.equal(projectQaStart(project({ stage: 'qa_in_progress', flow: skipped })), '2026-12-05T00:00:00Z')
    assert.equal(projectQaStart(project({ stage: 'prd_drafted', state: 'planned', flow })), null)
  })

  it('dates Done only for completed projects', () => {
    assert.equal(projectDoneAt(project({ state: 'completed', completed_at: '2026-12-21T00:00:00Z', flow })), '2026-12-21T00:00:00Z')
    assert.equal(projectDoneAt(project({ state: 'completed', completed_at: null, flow })), '2026-12-20T00:00:00Z')
    assert.equal(projectDoneAt(project({ state: 'started', completed_at: null, flow })), null)
  })
})

describe('due date expectations', () => {
  it('expects a due date from Dev In Progress on, but not while paused', () => {
    for (const stage of ['dev_in_progress', 'ready_for_qa', 'qa_in_progress', 'ready_for_uat', 'release_in_progress'] as const) {
      assert.equal(isDueDateExpected(project({ stage, state: 'started' })), true, stage)
    }
    for (const stage of ['scoped_for_sprint', 'engineering_planning', 'paused', 'intermittent', 'prd_complete'] as const) {
      assert.equal(isDueDateExpected(project({ stage, state: 'started' })), false, stage)
    }
  })

  it('treats Under Consideration to PRD Complete as Product', () => {
    assert.equal(isProductStage(project({ stage: 'prd_drafted', state: 'planned' })), true)
    assert.equal(isProductStage(project({ stage: 'scoped_for_sprint', state: 'planned' })), false)
  })
})

describe('excluded projects keep their stage rules', () => {
  it('applies Product and due-date rules to the real stage', () => {
    assert.equal(isProductStage(project({ excluded: true, stage: 'prd_drafted', state: 'planned' })), true)
    assert.equal(isDueDateExpected(project({ excluded: true, stage: 'dev_in_progress', state: 'started' })), true)
  })
})
