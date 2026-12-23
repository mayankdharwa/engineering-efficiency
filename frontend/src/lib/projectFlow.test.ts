import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { FlowSegmentOut, ProjectFlowOut, ProjectOut } from '../types.ts'
import {
  SLOW_MIN_SAMPLE,
  dueDateStops,
  engineeringStartedAt,
  fitTimelineWindow,
  flowCsv,
  formatDays,
  isSlow,
  leadSummary,
  percentile,
  stageSummary,
  timelineRows,
  uatLoopSummary,
  waitingByStage,
  waitingNow,
} from './projectFlow.ts'

const DAY = 86_400_000
const T0 = Date.parse('2026-12-01T00:00:00Z')
const iso = (days: number) => new Date(T0 + days * DAY).toISOString()

function flow(partial: Partial<ProjectFlowOut>): ProjectFlowOut {
  return {
    current_stage: null,
    current_status_name: null,
    current_since: null,
    uat_loops: 0,
    lead_started_at: null,
    lead_ended_at: null,
    lead_days: null,
    active_days: null,
    passive_days: null,
    lead_ongoing: true,
    stages: [],
    segments: [],
    ...partial,
  }
}

function project(id: number, projectFlow: ProjectFlowOut | null, excluded = false): ProjectOut {
  return { id, name: `P${id}`, excluded, flow: projectFlow } as ProjectOut
}

describe('percentile', () => {
  it('interpolates between ranks', () => {
    assert.equal(percentile([], 50), null)
    assert.equal(percentile([4, 1, 3, 2], 50), 2.5)
    assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90), 9.1)
  })
})

describe('formatDays', () => {
  it('uses one decimal under ten days and whole days above', () => {
    assert.equal(formatDays(null), '—')
    assert.equal(formatDays(0.04), '<0.1d')
    assert.equal(formatDays(3.24), '3.2d')
    assert.equal(formatDays(2), '2d')
    assert.equal(formatDays(12.6), '13d')
  })
})

describe('stage summaries', () => {
  const projects = [
    project(1, flow({ stages: [{ stage: 'prd_complete', days: 2, visits: 1, ongoing: false }] })),
    project(2, flow({ stages: [{ stage: 'prd_complete', days: 6, visits: 2, ongoing: false }] })),
    project(3, flow({ stages: [{ stage: 'prd_complete', days: 50, visits: 1, ongoing: true }] })),
    project(4, flow({ stages: [{ stage: 'prd_complete', days: 99, visits: 1, ongoing: false }] }), true),
    project(5, null),
  ]

  it('leaves out ongoing visits and excluded projects', () => {
    assert.deepEqual(stageSummary(projects, 'prd_complete'), { median: 4, p90: 5.6, n: 2 })
    assert.deepEqual(stageSummary(projects, 'prd_drafted'), { median: null, p90: null, n: 0 })
  })

  it('averages UAT loops over projects that reached Ready for UAT', () => {
    const uat = [
      project(1, flow({ uat_loops: 2, stages: [{ stage: 'ready_for_uat', days: 1, visits: 3, ongoing: false }] })),
      project(2, flow({ uat_loops: 0, stages: [{ stage: 'ready_for_uat', days: 1, visits: 1, ongoing: true }] })),
      project(3, flow({ uat_loops: 0 })),
    ]
    assert.deepEqual(uatLoopSummary(uat), { mean: 1, n: 2 })
  })

  it('takes lead time from completed projects only', () => {
    const summary = leadSummary([
      project(1, flow({ lead_ongoing: false, lead_days: 10, active_days: 8, passive_days: 2 })),
      project(2, flow({ lead_ongoing: false, lead_days: 20, active_days: 20, passive_days: 0 })),
      project(3, flow({ lead_ongoing: true, lead_days: 90, active_days: 90, passive_days: 0 })),
    ])
    assert.equal(summary.lead.median, 15)
    assert.equal(summary.lead.n, 2)
    assert.equal(summary.active, 14)
    assert.equal(summary.passive, 1)
  })
})

describe('waitingNow', () => {
  it('lists projects in a waitlist stage, longest first', () => {
    const rows = waitingNow(
      [
        project(1, flow({ current_stage: 'prd_complete', current_since: iso(8) })),
        project(2, flow({ current_stage: 'ready_for_uat', current_since: iso(2) })),
        project(3, flow({ current_stage: 'dev_in_progress', current_since: iso(0) })),
      ],
      T0 + 10 * DAY,
    )
    assert.deepEqual(
      rows.map((row) => [row.project.id, row.stage, row.days]),
      [
        [2, 'ready_for_uat', 8],
        [1, 'prd_complete', 2],
      ],
    )
  })
})

describe('timelineRows', () => {
  it('clips segments to the lead window and sorts by length', () => {
    const rows = timelineRows(
      [
        project(
          1,
          flow({
            lead_started_at: iso(2),
            lead_ended_at: iso(6),
            lead_ongoing: false,
            segments: [
              { status_id: 'b', status_name: 'Backlog', stage: 'backlog', started_at: iso(0), ended_at: iso(2), ongoing: false },
              { status_id: 'd', status_name: 'Dev In Progress', stage: 'dev_in_progress', started_at: iso(2), ended_at: iso(5), ongoing: false },
              { status_id: 'x', status_name: 'In Review (Old)', stage: null, started_at: iso(5), ended_at: iso(6), ongoing: false },
              { status_id: 'c', status_name: 'Completed', stage: 'completed', started_at: iso(6), ended_at: iso(9), ongoing: true },
            ],
          }),
        ),
        project(
          2,
          flow({
            lead_started_at: iso(0),
            segments: [
              { status_id: 'p', status_name: 'Paused', stage: 'paused', started_at: iso(0), ended_at: iso(9), ongoing: true },
            ],
          }),
        ),
      ],
      T0 + 10 * DAY,
    )
    assert.deepEqual(
      rows.map((row) => row.project.id),
      [2, 1],
    )
    assert.equal(rows[0].totalDays, 10)
    assert.equal(rows[0].segments[0].role, 'passive')
    assert.equal(rows[0].segments[0].days, 10)
    assert.deepEqual(
      rows[1].segments.map((item) => [item.label, item.role, item.offset, item.days]),
      [
        ['Dev In Progress', 'engineering', 0, 3],
        ['In Review (Old)', 'other', 3, 1],
      ],
    )
  })
})

describe('waitingByStage', () => {
  it('keeps every waiting stage, even an empty one', () => {
    const columns = waitingByStage(
      [project(1, flow({ current_stage: 'ready_for_qa', current_since: iso(1) }))],
      T0 + 3 * DAY,
    )
    assert.deepEqual(
      columns.map((column) => [column.stage, column.items.map((item) => item.project.id)]),
      [
        ['prd_complete', []],
        ['ready_for_qa', [1]],
        ['ready_for_uat', []],
      ],
    )
  })
})

describe('isSlow', () => {
  it('flags values above p90 only once enough projects finished the stage', () => {
    const few = { median: 2, p90: 3, n: SLOW_MIN_SAMPLE - 1 }
    const enough = { median: 2, p90: 3, n: SLOW_MIN_SAMPLE }
    assert.equal(isSlow(5, few), false)
    assert.equal(isSlow(5, enough), true)
    assert.equal(isSlow(3, enough), false)
    assert.equal(isSlow(null, enough), false)
  })
})

describe('flowCsv', () => {
  it('quotes names and writes one row per project with a flow', () => {
    const named = {
      ...project(1, flow({
        current_stage: 'prd_complete',
        lead_days: 3.456,
        stages: [{ stage: 'prd_drafted', days: 1.5, visits: 2, ongoing: false }],
      })),
      name: 'Alpha, "beta"',
    }
    const csv = flowCsv([named, project(2, null)])
    const lines = csv.trim().split('\n')
    assert.equal(lines.length, 2)
    assert.match(lines[1], /^"Alpha, ""beta""",PRD Complete,1\.5,2,/)
    assert.match(lines[1], /,3\.46,,,yes$/)
  })
})

describe('dueDateStops', () => {
  const change = (from: string | null, to: string | null, at: string) => ({
    changed_at: at,
    from_date: from,
    to_date: to,
    from_activity: true,
  })

  it('lists every due date and whether it moved later or earlier', () => {
    const stops = dueDateStops({
      target_date: '2026-09-10',
      due_date_history: [
        change('2026-09-01', '2026-09-15', '2026-08-20T00:00:00Z'),
        change('2026-09-15', '2026-09-10', '2026-09-08T00:00:00Z'),
      ],
    })
    assert.deepEqual(
      stops.map((stop) => [stop.date, stop.move, stop.current, stop.index, stop.count]),
      [
        ['2026-09-01', 'first', false, 1, 3],
        ['2026-09-15', 'later', false, 2, 3],
        ['2026-09-10', 'earlier', true, 3, 3],
      ],
    )
  })

  it('falls back to the target date, or nothing', () => {
    assert.deepEqual(
      dueDateStops({ target_date: '2026-10-01', due_date_history: [] }).map((stop) => stop.date),
      ['2026-10-01'],
    )
    assert.equal(dueDateStops({ target_date: null, due_date_history: [] }).length, 0)
  })
})

describe('fitTimelineWindow', () => {
  const day = (n: number) => n * 86_400_000

  it('leaves a far-out start outside the window', () => {
    const spans = [
      { start: day(-90), end: day(0) },
      ...[-20, -18, -15, -12, -10, -8, -5].map((start) => ({ start: day(start), end: day(0) })),
    ]
    const window = fitTimelineWindow(spans)
    assert.equal(window?.min, day(-20))
    assert.equal(window?.max, day(0))
    assert.equal(window?.clippedStarts, 1)
    assert.equal(window?.clippedEnds, 0)
  })

  it('keeps everything when nothing is far out or there are few rows', () => {
    const spans = [-30, -20, -10, -5].map((start) => ({ start: day(start), end: day(20) }))
    assert.deepEqual(fitTimelineWindow(spans), { min: day(-30), max: day(20), clippedStarts: 0, clippedEnds: 0 })
    assert.equal(fitTimelineWindow([{ start: day(-400), end: day(0) }])?.min, day(-400))
    assert.equal(fitTimelineWindow([]), null)
  })
})

describe('engineeringStartedAt', () => {
  const seg = (stage: FlowSegmentOut['stage'], started_at: string) =>
    ({ stage, started_at, ended_at: started_at, ongoing: false, status_id: null, status_name: null }) as FlowSegmentOut

  it('takes the latest entry into Engineering Planning', () => {
    const value = engineeringStartedAt(
      flow({
        segments: [
          seg('prd_drafted', '2026-12-01T00:00:00Z'),
          seg('engineering_planning', '2026-12-05T00:00:00Z'),
          seg('dev_in_progress', '2026-12-08T00:00:00Z'),
          seg('engineering_planning', '2026-12-12T00:00:00Z'),
        ],
      }),
    )
    assert.equal(value, '2026-12-12T00:00:00Z')
  })

  it('falls back to the first Dev In Progress entry, else null', () => {
    const value = engineeringStartedAt(
      flow({
        segments: [
          seg('dev_in_progress', '2026-11-10T00:00:00Z'),
          seg('paused', '2026-11-20T00:00:00Z'),
          seg('dev_in_progress', '2026-11-25T00:00:00Z'),
        ],
      }),
    )
    assert.equal(value, '2026-11-10T00:00:00Z')
    assert.equal(engineeringStartedAt(flow({ segments: [seg('prd_drafted', '2026-12-01T00:00:00Z')] })), null)
    assert.equal(engineeringStartedAt(null), null)
  })
})
