import { describe, expect, test } from 'bun:test'
import { buildCalendar } from './deliveryCalendar'
import { OVERDUE_NEEDS_REASON_TEXT, dueChangeNeedsReason, isOverdue, overdueDays, overdueStateOf } from './overdue'

// 2026-12-05 23:00 in São Paulo (UTC-3) is already 2026-12-06 02:00Z; midnight there is 03:00Z.
const BRT_2300_DEC5 = Date.parse('2026-12-06T02:00:00Z')
const BRT_0000_DEC6 = Date.parse('2026-12-06T03:00:00Z')

describe('overdueDays — the owner\'s day (America/Sao_Paulo), whatever the machine clock', () => {
  test('a due day is late only from the NEXT day on, on the owner\'s clock', () => {
    // UTC is already Dec 6, but in São Paulo it is still Dec 5 23:00: a Dec 5 deadline is NOT late yet.
    expect(overdueDays({ dueDate: '2026-12-05', status: 'in_progress' }, BRT_2300_DEC5)).toBe(0)
    expect(overdueDays({ dueDate: '2026-12-05', status: 'in_progress' }, BRT_0000_DEC6)).toBe(1)
    expect(overdueDays({ dueDate: '2026-12-04', status: 'todo' }, BRT_2300_DEC5)).toBe(1)
    expect(overdueDays({ dueDate: '2026-12-01', status: 'todo' }, BRT_0000_DEC6)).toBe(5)
  })
  test('the answer does not move with the process TZ (UTC vs America/Sao_Paulo)', async () => {
    for (const tz of ['UTC', 'America/Sao_Paulo']) {
      const proc = Bun.spawn([process.execPath, '-e', `
        const { overdueDays } = await import(${JSON.stringify(import.meta.dir + '/overdue.ts')})
        console.log(JSON.stringify([
          overdueDays({ dueDate: '2026-12-05', status: 'todo' }, ${BRT_2300_DEC5}),
          overdueDays({ dueDate: '2026-12-05', status: 'todo' }, ${BRT_0000_DEC6}),
        ]))`], { env: { ...process.env, TZ: tz }, stdout: 'pipe', stderr: 'pipe' })
      expect(JSON.parse((await new Response(proc.stdout).text()).trim())).toEqual([0, 1])
    }
  })
  test('delivered, in review, abandoned, parked and undated items are never late', () => {
    for (const status of ['done', 'in_review', 'abandoned', 'ideias_adiado']) {
      expect(isOverdue({ dueDate: '2026-01-01', status }, BRT_0000_DEC6)).toBe(false)
    }
    expect(isOverdue({ status: 'todo' }, BRT_0000_DEC6)).toBe(false)
    expect(isOverdue({ dueDate: '', status: 'todo' }, BRT_0000_DEC6)).toBe(false)
  })
  test('a due moment with a time is late the instant it passes', () => {
    expect(isOverdue({ dueDate: '2026-12-05T20:00:00-03:00', status: 'todo' }, Date.parse('2026-12-05T22:59:00Z'))).toBe(false)
    expect(isOverdue({ dueDate: '2026-12-05T20:00:00-03:00', status: 'todo' }, Date.parse('2026-12-05T23:01:00Z'))).toBe(true)
  })
})

describe('dueChangeNeedsReason — a late date moves only with a written reason', () => {
  const late = { dueDate: '2026-12-01', status: 'in_progress' }
  test('refused without a reason (or a blank one), allowed with one', () => {
    expect(dueChangeNeedsReason(late, { dueDate: '2026-12-20' }, BRT_0000_DEC6)).toBe(true)
    expect(dueChangeNeedsReason(late, { dueDate: '2026-12-20', reason: '   ' }, BRT_0000_DEC6)).toBe(true)
    expect(dueChangeNeedsReason(late, { dueDate: '2026-12-20', reason: 'waiting on QA' }, BRT_0000_DEC6)).toBe(false)
  })
  test('clearing the day counts as a change; writing the same day back or editing something else does not', () => {
    expect(dueChangeNeedsReason(late, { dueDate: '' }, BRT_0000_DEC6)).toBe(true)
    expect(dueChangeNeedsReason(late, { dueDate: '2026-12-01' }, BRT_0000_DEC6)).toBe(false)
    expect(dueChangeNeedsReason(late, {}, BRT_0000_DEC6)).toBe(false)
  })
  test('an item that is not late moves freely', () => {
    expect(dueChangeNeedsReason({ dueDate: '2026-12-20', status: 'todo' }, { dueDate: '2026-12-25' }, BRT_0000_DEC6)).toBe(false)
    expect(dueChangeNeedsReason({ dueDate: '2026-12-01', status: 'done' }, { dueDate: '2026-12-25' }, BRT_0000_DEC6)).toBe(false)
  })
  test('the refusal sentence names the parameter to send, in both languages', () => {
    expect(OVERDUE_NEEDS_REASON_TEXT.en).toContain('`reason`')
    expect(OVERDUE_NEEDS_REASON_TEXT.pt).toContain('`reason`')
    expect(OVERDUE_NEEDS_REASON_TEXT.pt).not.toBe(OVERDUE_NEEDS_REASON_TEXT.en)
  })
})

describe('overdueStateOf — a typed day is late, an estimated one only passed', () => {
  test('kind follows dueEstimated; a closed or parked parent silences both', () => {
    expect(overdueStateOf({ dueDate: '2026-12-04', status: 'todo' }, BRT_0000_DEC6)).toEqual({ kind: 'late', days: 2 })
    expect(overdueStateOf({ dueDate: '2026-12-04', status: 'todo', dueEstimated: true }, BRT_0000_DEC6)).toEqual({ kind: 'estimated', days: 2 })
    for (const parentStatus of ['done', 'abandoned', 'ideias_adiado']) {
      expect(overdueStateOf({ dueDate: '2026-12-04', status: 'todo', parentStatus }, BRT_0000_DEC6)).toBeNull()
    }
  })
})

describe('the calendar and the board read the same rule', () => {
  const cases = [
    { name: 'typed day', status: 'in_progress', dueEstimated: false },
    { name: 'estimated day', status: 'in_progress', dueEstimated: true },
    { name: 'done', status: 'done', dueEstimated: false },
    { name: 'abandoned', status: 'abandoned', dueEstimated: false },
    { name: 'parked', status: 'ideias_adiado', dueEstimated: false },
    { name: 'parent closed', status: 'in_progress', dueEstimated: false, taskStatus: 'done' },
  ]
  for (const c of cases) {
    for (const source of ['live', 'record'] as const) {
      // A record of a done/abandoned subtask is not drawn at all, which the board agrees with (no badge).
      test(`${c.name} (${source})`, () => {
        const date = { dueDate: '2026-12-04', ...(c.dueEstimated ? { dueEstimated: true } : {}) }
        const reply = buildCalendar({
          nowMs: BRT_0000_DEC6, resets: [],
          tasks: [{ id: 't', title: 'T', status: c.taskStatus ?? 'in_progress' }],
          subtasks: [{ id: 's', taskId: 't', title: 'S', status: c.status, ...date }],
          records: source === 'record' ? [{ subtaskId: 's', taskId: 't', phase: 'executando' }] : [],
          lives: source === 'live' ? [{
            key: 't/s', taskId: 't', taskTitle: 'T', subtaskId: 's', title: 'S', stage: 'running',
            startedAtMs: BRT_0000_DEC6 - 3600_000, stageSinceMs: BRT_0000_DEC6 - 3600_000, harnesses: [], models: [],
            eta: { kind: 'none' }, stageEta: { kind: 'none' }, publishEta: { kind: 'none' }, deliveredAtMs: null,
          }] : [],
        })
        const board = overdueStateOf({ status: c.status, parentStatus: c.taskStatus ?? 'in_progress', ...date }, BRT_0000_DEC6)
        const piece = reply.pieces.find(p => p.key === 't/s')
        const kind = piece?.late ? 'late' : piece?.overdueKind === 'estimated' ? 'estimated' : null
        expect(kind).toBe(board?.kind ?? null)
      })
    }
  }
})
