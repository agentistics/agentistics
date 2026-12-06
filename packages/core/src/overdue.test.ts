import { describe, expect, test } from 'bun:test'
import { OVERDUE_NEEDS_REASON_MESSAGE, dueChangeNeedsReason, isOverdue, overdueDays } from './overdue'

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
  test('the refusal sentence names the parameter to send', () => {
    expect(OVERDUE_NEEDS_REASON_MESSAGE).toContain('`reason`')
  })
})
