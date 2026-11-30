/**
 * QUADRO.ESTADO-REAL — "324 atrasadas" (owner 29/11). The 326 the old reading counted are, with this code on a copy of the
 * real board: 12 really late + 295 delivered and waiting on the owner's validation + 19 with a due day the server ESTIMATED
 * in bulk (25/11). Fixtures below are shaped like those rows (titles redacted).
 */
import { describe, expect, test } from 'bun:test'
import { buildCalendar, calendarOverdueCounts, overdueKindOf, type CalLiveInput, type CalSubtaskInput } from './deliveryCalendar'

const NOW = Date.parse('2026-11-29T17:26:14.596Z')
const H = 3600_000
const live = (key: string, stage: CalLiveInput['stage']): CalLiveInput => ({
  key, stage, taskId: key.split('/')[0]!, taskTitle: 'Motor', subtaskId: key.split('/')[1] ?? null, title: `<redacted ${key}>`,
  startedAtMs: NOW - 96 * H, stageSinceMs: NOW - 72 * H, harnesses: ['claude'], models: ['claude-opus-5-5'],
  eta: { kind: 'none', reason: 'no-history' }, stageEta: { kind: 'none', reason: 'no-history' }, publishEta: { kind: 'none', reason: 'no-history' }, deliveredAtMs: null,
})
const sub = (id: string, status: string, dueDate: string, dueEstimated = false): CalSubtaskInput => ({ id, taskId: 't', title: id, status, dueDate, ...(dueEstimated ? { dueEstimated: true } : {}) })

describe('what "atrasada" means', () => {
  test('overdueKindOf: review beats estimate, an estimated day is not a late one', () => {
    expect(overdueKindOf('leader', true)).toBe('awaiting-validation')
    expect(overdueKindOf('leader', false)).toBe('awaiting-validation')
    expect(overdueKindOf('running', true)).toBe('estimated')
    expect(overdueKindOf('running', false)).toBe('late')
    expect(overdueKindOf('merge', false)).toBe('late')
  })

  test('Live pieces: only open work past its own TYPED day is late; the other two are counted apart', () => {
    const r = buildCalendar({ nowMs: NOW, records: [], resets: [], tasks: [{ id: 't', title: 'Motor', status: 'in_progress' }],
      subtasks: [
        sub('review', 'in_review', '2026-11-25', true), // delivered, bulk-estimated day
        sub('reviewTyped', 'in_review', '2026-11-20'), // delivered, typed day
        sub('runEst', 'in_progress', '2026-11-25', true),
        sub('runReal', 'in_progress', '2026-11-21'),
        sub('future', 'in_progress', '2026-12-05'),
      ],
      lives: [live('t/review', 'leader'), live('t/reviewTyped', 'leader'), live('t/runEst', 'running'), live('t/runReal', 'running'), live('t/future', 'running')],
    })
    const by = Object.fromEntries(r.pieces.map(p => [p.subtaskId, p]))
    expect(by.review).toMatchObject({ late: false, overdueKind: 'awaiting-validation' })
    expect(by.reviewTyped).toMatchObject({ late: false, overdueKind: 'awaiting-validation' })
    expect(by.runEst).toMatchObject({ late: false, overdueKind: 'estimated' })
    expect(by.runReal).toMatchObject({ late: true, overdueKind: 'late' })
    expect(by.future!.late).toBe(false)
    expect(by.future!.overdueKind).toBeUndefined()
    expect(calendarOverdueCounts(r.pieces)).toEqual({ late: 1, 'awaiting-validation': 2, estimated: 1 })
    // The counters add up to every piece whose day has passed: nothing is dropped, nothing is counted twice.
    expect(r.pieces.filter(p => p.overdueSinceMs != null).length).toBe(4)
  })

  test('a record still saying "executando" on a piece the board moved to in_review is a delivered piece, not running late', () => {
    // 43 such rows on 29/11 ("Em desenvolvimento · atrasada", nobody on them for days).
    const r = buildCalendar({ nowMs: NOW, lives: [], resets: [], tasks: [{ id: 't', title: 'Motor', status: 'in_progress' }],
      subtasks: [sub('stale', 'in_review', '2026-11-21'), sub('rework', 'in_progress', '2026-11-21')],
      records: [{ subtaskId: 'stale', taskId: 't', phase: 'executando' }, { subtaskId: 'rework', taskId: 't', phase: 'executando' }],
    })
    const by = Object.fromEntries(r.pieces.map(p => [p.subtaskId, p]))
    expect(by.stale).toMatchObject({ stage: 'leader', late: false, overdueKind: 'awaiting-validation' })
    expect(by.rework).toMatchObject({ stage: 'running', late: true, overdueKind: 'late' })
  })

  test('a parked piece is never overdue of any kind', () => {
    const r = buildCalendar({ nowMs: NOW, records: [], resets: [], tasks: [{ id: 't', title: 'Motor', status: 'in_progress' }],
      subtasks: [sub('parked', 'ideias_adiado', '2026-11-21')], lives: [live('t/parked', 'running')] })
    expect(r.pieces[0]!.late).toBe(false)
    expect(r.pieces[0]!.overdueKind).toBeUndefined()
  })
})
