import { describe, expect, test } from 'bun:test'
import { leaderOverdueText, overdueListing, planOverdue, sweepOverdue, type OverdueItem, type OverdueReaction, type OverdueSweepDeps } from './overdue-reaction'

const DEC6_0000_BRT = Date.parse('2026-12-06T03:00:00Z')
const DEC5_2300_BRT = Date.parse('2026-12-06T02:00:00Z')
const DEC7_1200_BRT = Date.parse('2026-12-07T15:00:00Z')

const item = (over: Partial<OverdueItem> = {}): OverdueItem => ({
  kind: 'subtask', id: 's-1', taskId: 't-1', title: 'Piece', taskTitle: 'Task', dueDate: '2026-12-04', status: 'in_progress', taskStatus: 'in_progress', ...over,
})

describe('planOverdue — the right items, once per item per day', () => {
  test('picks only open items whose due day passed on the OWNER\'s clock', () => {
    const items = [
      item({ id: 'late' }),
      item({ id: 'today', dueDate: '2026-12-05' }), // still Dec 5 in São Paulo at 23:00
      item({ id: 'future', dueDate: '2026-12-09' }),
      item({ id: 'done', status: 'done' }),
      item({ id: 'review', status: 'in_review' }),
      item({ id: 'parent-done', taskStatus: 'done' }),
    ]
    expect(planOverdue({ items, now: DEC5_2300_BRT }).map(r => r.id)).toEqual(['late'])
    expect(planOverdue({ items, now: DEC6_0000_BRT }).map(r => r.id)).toEqual(['late', 'today'])
  })
  test('an item already reacted to TODAY is skipped; the next day it is picked again', () => {
    const marked = item({ noticeDay: '2026-12-06' })
    expect(planOverdue({ items: [marked], now: DEC6_0000_BRT })).toEqual([])
    expect(planOverdue({ items: [marked], now: DEC7_1200_BRT }).map(r => r.day)).toEqual(['2026-12-07'])
  })
  test('a task itself (not a subtask) is judged on its own status', () => {
    const t = item({ kind: 'task', id: 't-1', status: 'todo', taskStatus: 'todo' })
    expect(planOverdue({ items: [t], now: DEC6_0000_BRT })).toHaveLength(1)
  })
  test('the leader text demands a new day WITH a reason, or resuming, and names the door', () => {
    const r = planOverdue({ items: [item()], now: DEC6_0000_BRT })[0]!
    const text = leaderOverdueText(r)
    expect(text).toContain('overdue')
    expect(text).toContain('reason')
    expect(text).toContain('agentistics_task_subtask')
    expect(text).toContain('resume')
    expect(leaderOverdueText({ ...r, kind: 'task' })).toContain('agentistics_task_edit')
  })
  test('overdueListing names every late item, most late first, and drops the exempt', () => {
    const rows = overdueListing([item({ id: 'a', dueDate: '2026-12-05' }), item({ id: 'b', dueDate: '2026-12-01' }), item({ id: 'c', status: 'done' })], DEC6_0000_BRT)
    expect(rows.map(r => [r.id, r.daysLate])).toEqual([['b', 5], ['a', 1]])
  })
})

function harness(over: Partial<OverdueSweepDeps> & { items: OverdueItem[]; now: number }) {
  const log = { told: [] as Array<[string, string]>, owner: [] as string[], recorded: [] as Array<[string, string]>, marked: [] as string[] }
  const deps: OverdueSweepDeps = {
    leaderOf: async () => 'leader-1',
    messageLeader: async (id, text) => { log.told.push([id, text]); return true },
    notifyOwner: async r => { log.owner.push(r.id) },
    record: async (r: OverdueReaction, to) => { log.recorded.push([r.id, to]) },
    mark: async r => { log.marked.push(r.id) },
    ...over,
  }
  return { deps, log }
}

describe('sweepOverdue — wakes the leader, else the owner, records, then marks', () => {
  test('a live leader is messaged, the item is recorded and marked; the owner is not bothered', async () => {
    const { deps, log } = harness({ items: [item()], now: DEC6_0000_BRT })
    const done = await sweepOverdue(deps)
    expect(done?.map(d => d.to)).toEqual(['leader-1'])
    expect(log.told).toHaveLength(1)
    expect(log.owner).toEqual([])
    expect(log.recorded).toEqual([['s-1', 'leader-1']])
    expect(log.marked).toEqual(['s-1'])
  })
  test('no live leader → the owner\'s bell; an unreachable leader falls back to the bell too', async () => {
    const none = harness({ items: [item()], now: DEC6_0000_BRT, leaderOf: async () => undefined })
    expect((await sweepOverdue(none.deps))?.map(d => d.to)).toEqual(['owner'])
    expect(none.log.owner).toEqual(['s-1'])
    const dead = harness({ items: [item()], now: DEC6_0000_BRT, messageLeader: async () => false })
    expect((await sweepOverdue(dead.deps))?.map(d => d.to)).toEqual(['owner'])
  })
  test('nobody could be told → nothing is marked, so the next sweep retries', async () => {
    const { deps, log } = harness({ items: [item()], now: DEC6_0000_BRT, leaderOf: async () => undefined, notifyOwner: async () => { throw new Error('down') } })
    expect(await sweepOverdue(deps)).toEqual([])
    expect(log.marked).toEqual([])
  })
  test('a second sweep the same day does nothing (the mark the first one wrote is honoured)', async () => {
    const first = harness({ items: [item()], now: DEC6_0000_BRT })
    await sweepOverdue(first.deps)
    const marked = item({ noticeDay: '2026-12-06' })
    const again = harness({ items: [marked], now: DEC6_0000_BRT + 3 * 3600_000 })
    expect(await sweepOverdue(again.deps)).toEqual([])
    expect(again.log.told).toEqual([])
    const nextDay = harness({ items: [marked], now: DEC7_1200_BRT })
    expect((await sweepOverdue(nextDay.deps))?.length).toBe(1)
  })
  test('an unreadable board decides nothing', async () => {
    const { deps, log } = harness({ items: [], now: DEC6_0000_BRT })
    expect(await sweepOverdue({ ...deps, items: null })).toBeNull()
    expect(log.told).toEqual([])
  })
})
