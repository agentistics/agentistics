import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ORPHAN_WORKER_DELAY_MS, clockOf, leaderNoticeText, orphanEntryOf, planOrphanWorkers, sweepOrphanWorkers,
  type OrphanNotice, type OrphanRow,
} from './orphan-worker-notice'
import { createSessionRegistry } from './registry'

const T0 = Date.parse('2026-11-28T04:01:00Z')
const MIN = 60_000

const leader = (o: Partial<OrphanRow> = {}): OrphanRow => ({ id: 'lead-1', alive: false, leader: true, taskId: 't-1', conversationId: 'c-lead-1', endedMs: T0, ...o })
const worker = (o: Partial<OrphanRow> = {}): OrphanRow => ({ id: 'work-1', alive: true, leader: false, title: 'Fix the thing', taskId: 't-1', parentSessionId: 'lead-1', ...o })

describe('planOrphanWorkers', () => {
  it('no notice before the delay; the orphaning is recorded with the parent\'s end', () => {
    const p = planOrphanWorkers({ rows: [leader(), worker()], ledger: {}, now: T0 + 5 * MIN })
    expect(p.notices).toEqual([])
    expect(p.ledger).toEqual({ 'work-1': { since: T0 } })
    expect(p.changed).toBe(true)
  })

  it('the orphan is told after the delay, to the owner when no leader lives on the task', () => {
    const p = planOrphanWorkers({ rows: [leader(), worker()], ledger: {}, now: T0 + ORPHAN_WORKER_DELAY_MS })
    expect(p.notices).toEqual([{ workerId: 'work-1', title: 'Fix the thing', taskId: 't-1', since: T0 }])
  })

  it('a parent that is alive, or reopened under its conversation, is custody', () => {
    expect(planOrphanWorkers({ rows: [leader({ alive: true, endedMs: undefined }), worker()], ledger: {}, now: T0 + 60 * MIN }).ledger).toEqual({})
    const reopened: OrphanRow = { id: 'lead-2', alive: true, leader: true, conversationId: 'c-lead-1' }
    expect(planOrphanWorkers({ rows: [leader(), reopened, worker()], ledger: {}, now: T0 + 60 * MIN }).ledger).toEqual({})
    // The conversation the worker recorded at spawn works even after the parent row is purged.
    expect(planOrphanWorkers({ rows: [reopened, worker({ parentConversationId: 'c-lead-1' })], ledger: {}, now: T0 + 60 * MIN }).ledger).toEqual({})
  })

  it('a hand-off chain that ends in a live leader adopts the worker', () => {
    const succ: OrphanRow = { id: 'lead-2', alive: true, leader: true, taskId: 't-other', conversationId: 'c-lead-2' }
    const p = planOrphanWorkers({ rows: [leader({ handoffTo: 'lead-2' }), succ, worker()], ledger: {}, now: T0 + 60 * MIN })
    expect(p.ledger).toEqual({})
    expect(p.notices).toEqual([])
  })

  it('a live leader of the same task (no hand-off) gets the notice instead of the owner', () => {
    const other: OrphanRow = { id: 'lead-9', alive: true, leader: true, taskId: 't-1', conversationId: 'c-9' }
    const p = planOrphanWorkers({ rows: [leader(), other, worker()], ledger: {}, now: T0 + 11 * MIN })
    expect(p.notices).toEqual([{ workerId: 'work-1', title: 'Fix the thing', taskId: 't-1', since: T0, leaderId: 'lead-9' }])
    // A leader that only DECLARES the task (leads) counts too.
    const declaring: OrphanRow = { id: 'lead-8', alive: true, leader: true, taskId: 't-x', leads: ['t-1'] }
    expect(planOrphanWorkers({ rows: [leader(), declaring, worker()], ledger: {}, now: T0 + 11 * MIN }).notices[0]!.leaderId).toBe('lead-8')
  })

  it('one notice only: a notified orphan is never planned again', () => {
    const p = planOrphanWorkers({ rows: [leader(), worker()], ledger: { 'work-1': { since: T0, notifiedAt: T0 + 10 * MIN, to: 'owner' } }, now: T0 + 300 * MIN })
    expect(p.notices).toEqual([])
    expect(p.changed).toBe(false)
  })

  it('a worker that ended, or was adopted, clears its mark', () => {
    const ledger = { 'work-1': { since: T0, notifiedAt: T0 + 10 * MIN, to: 'owner' } }
    const ended = planOrphanWorkers({ rows: [leader(), worker({ alive: false })], ledger, now: T0 + 60 * MIN })
    expect(ended.ledger).toEqual({})
    expect(ended.changed).toBe(true)
    const adopted = planOrphanWorkers({ rows: [leader(), worker({ parentSessionId: 'lead-3' }), { id: 'lead-3', alive: true, leader: true }], ledger, now: T0 + 60 * MIN })
    expect(adopted.ledger).toEqual({})
    // Gone from the fleet entirely: cleared as well.
    expect(planOrphanWorkers({ rows: [leader()], ledger, now: T0 + 60 * MIN }).ledger).toEqual({})
  })

  it('a parent with no known end waits the delay from when the sweep first saw the orphan', () => {
    const now = T0 + 120 * MIN
    const first = planOrphanWorkers({ rows: [worker()], ledger: {}, now })
    expect(first.notices).toEqual([])
    expect(first.ledger['work-1']!.since).toBe(now)
    expect(planOrphanWorkers({ rows: [worker()], ledger: first.ledger, now: now + ORPHAN_WORKER_DELAY_MS }).notices).toHaveLength(1)
  })

  it('leaders, dead workers and sessions with no parent are never orphans', () => {
    const rows: OrphanRow[] = [leader(), worker({ leader: true }), { id: 'w2', alive: true, leader: false }, worker({ id: 'w3', alive: false })]
    expect(planOrphanWorkers({ rows, ledger: {}, now: T0 + 60 * MIN }).ledger).toEqual({})
  })
})

describe('notice text', () => {
  it('names the worker and the local clock time it was left alone', () => {
    const n: OrphanNotice = { workerId: 'work-1', title: 'Fix the thing', taskId: 't-1', since: T0 }
    const d = new Date(T0)
    const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    expect(clockOf(T0)).toBe(hhmm)
    expect(leaderNoticeText(n)).toContain(`"Fix the thing" (work-1) has had no leader since ${hhmm}`)
  })
})

describe('sweepOrphanWorkers', () => {
  let dir = ''
  let file = ''
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'orphan-workers-'))
    file = join(dir, 'managed-sessions.json')
    await createSessionRegistry(file).add({ id: 'work-1', harness: 'claude', cwd: dir, createdAt: new Date(T0).toISOString() })
  })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

  /** The stored mark, read by a registry that has seen nothing before: what a restarted server reads. */
  const markOf = async () => (await createSessionRegistry(file).read()).find(r => r.id === 'work-1')?.orphanNotice

  const run = async (o: { rows: OrphanRow[] | null; now: number; leaderOk?: boolean }) => {
    const owner: OrphanNotice[] = []
    const led: Array<{ id: string; text: string }> = []
    // A fresh registry on every run: nothing survives between sweeps but the file.
    const registry = createSessionRegistry(file)
    const mark = await markOf()
    await sweepOrphanWorkers({
      now: o.now,
      rows: o.rows?.map(r => (r.id === 'work-1' && mark ? { ...r, mark } : r)) ?? null,
      saveMark: (id, orphanNotice) => registry.patch(id, { orphanNotice }),
      messageLeader: async (id, text) => { led.push({ id, text }); return o.leaderOk ?? true },
      notifyOwner: async n => { owner.push(n) },
    })
    return { owner, led }
  }

  it('tells the owner once, and a restart (a fresh read of the registry) does not repeat it', async () => {
    const rows = [leader(), worker()]
    expect((await run({ rows, now: T0 + 5 * MIN })).owner).toEqual([])
    expect(await markOf()).toEqual({ since: T0 })
    expect((await run({ rows, now: T0 + 11 * MIN })).owner).toHaveLength(1)
    expect((await run({ rows, now: T0 + 12 * MIN })).owner).toEqual([])
    expect(await markOf()).toEqual({ since: T0, notifiedAt: T0 + 11 * MIN, to: 'owner' })
    expect((await run({ rows, now: T0 + 600 * MIN })).owner).toEqual([])
  })

  it('a bell that fails leaves the worker unmarked, so it is told on the next sweep', async () => {
    await sweepOrphanWorkers({
      now: T0 + 11 * MIN, rows: [leader(), worker()],
      saveMark: (id, orphanNotice) => createSessionRegistry(file).patch(id, { orphanNotice }),
      messageLeader: async () => false,
      notifyOwner: async () => { throw new Error('bell down') },
    })
    expect((await markOf())?.notifiedAt).toBeUndefined()
    expect((await run({ rows: [leader(), worker()], now: T0 + 12 * MIN })).owner).toHaveLength(1)
  })

  it('a stored mark that is not shaped like one is dropped, and the session kept', () => {
    expect(orphanEntryOf({ since: 'yesterday' })).toBeUndefined()
    expect(orphanEntryOf('x')).toBeUndefined()
    expect(orphanEntryOf({ since: T0, to: 3, extra: 1 })).toEqual({ since: T0 })
  })

  it('a live leader of the task is messaged instead of the owner', async () => {
    const rows = [leader(), { id: 'lead-9', alive: true, leader: true, taskId: 't-1' }, worker()]
    const out = await run({ rows, now: T0 + 11 * MIN })
    expect(out.owner).toEqual([])
    expect(out.led.map(x => x.id)).toEqual(['lead-9'])
    expect((await markOf())!.to).toBe('lead-9')
  })

  it('a leader that cannot be reached falls back to the owner\'s bell', async () => {
    const rows = [leader(), { id: 'lead-9', alive: true, leader: true, taskId: 't-1' }, worker()]
    const out = await run({ rows, now: T0 + 11 * MIN, leaderOk: false })
    expect(out.owner).toHaveLength(1)
    expect((await markOf())!.to).toBe('owner')
  })

  it('an unreadable fleet decides and clears nothing', async () => {
    await run({ rows: [leader(), worker()], now: T0 + 11 * MIN })
    const before = readFileSync(file, 'utf8')
    expect((await run({ rows: null, now: T0 + 30 * MIN })).owner).toEqual([])
    expect(readFileSync(file, 'utf8')).toBe(before)
  })

  it('a worker that ends clears its mark, so a later orphaning is told again', async () => {
    await run({ rows: [leader(), worker()], now: T0 + 11 * MIN })
    await run({ rows: [leader(), worker({ alive: false })], now: T0 + 20 * MIN })
    expect(await markOf()).toBeUndefined()
  })
})
