/** M5 · the loop, with an INJECTED clock, transport and stores: no network, no disk, no timers (05-board-sync §3, §5.2, §5.4, 01 §1). */
import { describe, expect, test } from 'bun:test'
import type { TaskBook } from '../sessions/task-model'
import { CappedBodyError } from '../cloud/capped-body'
import { localHhmm } from './context'
import { createBoardSyncLoop, PULL_INTERVAL_MS, type BoardTransport, type HttpReply, type LoopEvent, type LoopState } from './loop'
import { editEntity, queueCreate, queueDelete } from './outbox'
import { newSidecar, type Sidecar } from './local'
import { projectRecord } from './project'
import type { BoardChanges, BoardOpsRequest, BoardOpsResult, BoardState, Entity } from './wire'
import { context, emptyBook, entityOf, seedSubtask, seedTask, T0, TASK } from './world.testing'

// ── fakes ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const BOARD_OK: BoardState = {
  workspaceId: 'ws_1', personal: false, rev: 0, adoption: 'merge', permissions: ['board.read', 'board.write'],
  people: [{ userId: 'usr_ana', name: 'Ana' }],
}
const EMPTY_PAGE: BoardChanges = { cursor: 0, more: false, entities: [] }

function fakes(book: TaskBook = emptyBook()) {
  let side: Sidecar | null = null
  let nowMs = Date.parse('2026-12-09T09:00:00.000Z')
  const timers: { at: number; fn: () => void; live: boolean }[] = []
  const calls: string[] = []
  const posted: BoardOpsRequest[] = []
  const queries: { cursor: number; limit: number; full?: 1 }[] = []
  const script = {
    board: [] as (HttpReply<any> | 'throw')[],
    ops: [] as ((r: BoardOpsRequest) => HttpReply<any> | 'throw')[],
    changes: [] as (HttpReply<any> | 'throw')[],
  }
  const take = <T>(q: T[], fallback: T): T => (q.length ? q.shift()! : fallback)
  const transport: BoardTransport = {
    async getBoard() {
      calls.push('board')
      const r = take(script.board, { status: 200, body: BOARD_OK } as HttpReply<any> | 'throw')
      if (r === 'throw') throw new Error('offline')
      return r
    },
    async getChanges(q) {
      calls.push('changes'); queries.push(q)
      const r = take(script.changes, { status: 200, body: EMPTY_PAGE } as HttpReply<any> | 'throw')
      if (r === 'throw') throw new Error('offline')
      return r
    },
    async postOps(req) {
      calls.push('ops'); posted.push(structuredClone(req))
      const r = take(script.ops, () => ({ status: 200, body: { rev: 1, clockSkewMs: 0, results: req.ops.map((o, i) => ({ index: i, id: o.id, status: 'duplicate' })) } }) as HttpReply<any>)(req)
      if (r === 'throw') throw new Error('offline')
      return r
    },
  }
  const events: LoopEvent[] = []
  const ctx = context()
  const loop = createBoardSyncLoop({
    book: { async transactBook(fn) { const copy = structuredClone(book); const out = await fn(copy); book = copy; return out } },
    side: {
      async update(init, fn) { const copy = structuredClone(side ?? init()); const out = await fn(copy); side = copy; return out },
    },
    context: () => ctx,
    transport,
    clock: {
      now: () => nowMs,
      after(ms, fn) { const t = { at: nowMs + ms, fn, live: true }; timers.push(t); return () => { t.live = false } },
    },
    onEvent: e => events.push(e),
  })
  return {
    loop, ctx, calls, posted, queries, script, events, timers,
    book: () => book,
    side: () => side!,
    /** mutate the live book + sidecar like the app's local write door would (outside any cycle) */
    local(fn: (st: { book: TaskBook; side: Sidecar }) => void) { side ??= newSidecar(ctx.machineId); fn({ book, side }) },
    advance(ms: number) { nowMs += ms },
    /** run every timer due now */
    async tick() { const due = timers.filter(t => t.live && t.at <= nowMs); for (const t of due) { t.live = false; t.fn() } await Promise.resolve() },
    now: () => nowMs,
  }
}

const queued = (w: ReturnType<typeof fakes>) => w.side().outbox.map(p => p.op)
const states = (w: ReturnType<typeof fakes>): LoopState[] => w.events.filter(e => e.type === 'state').map(e => (e as { state: LoopState }).state)

function createTaskLocally(w: ReturnType<typeof fakes>): void {
  w.local(st => { seedTask(st as never); queueCreate(w.ctx, st, 'task', TASK, { person: true }, T0) })
}

// ── tests ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────

describe('push then pull', () => {
  test('a local create is pushed, its result taken, then the board is pulled — in that order', async () => {
    const w = fakes()
    createTaskLocally(w)
    w.script.ops.push(req => ({ status: 200, body: { rev: 7, clockSkewMs: 0, results: [{ index: 0, id: TASK, status: 'applied', entity: entityOf(req.ops[0]!, 7) }] } }))
    const next = await w.loop.cycle()
    expect(w.calls).toEqual(['board', 'ops', 'changes'])
    expect(next).toBe(PULL_INTERVAL_MS)
    expect(queued(w)).toEqual([])
    expect(w.side().inflight).toBeUndefined()
    expect(w.side().fields[`task:${TASK}`]!.title).toBe(7)
    expect(w.posted[0]!.ops[0]).toMatchObject({ op: 'create', kind: 'task', id: TASK })
    expect(w.posted[0]!.clientTime).toBe(new Date(w.now()).toISOString())
    expect(w.queries[0]).toEqual({ cursor: 0, limit: 200 })
    expect(w.loop.state()).toBe('idle')
  })

  test('pages are applied in ascending rev, the cursor follows the last page, and a page is durable on its own', async () => {
    const w = fakes()
    const ana = (id: string, rev: number): Entity => entityOf({ op: 'create', kind: 'task', id, at: T0, actor: { kind: 'person' }, fields: { title: id, statusGroup: { status: 'todo', blockedReason: null, deliveredAt: null } } }, rev, 'usr_bru', 'mch_bru01')
    w.script.changes.push(
      { status: 200, body: { cursor: 5, more: true, entities: [ana('t-aaaaaaaa01', 5)] } },
      { status: 200, body: { cursor: 9, more: false, entities: [ana('t-aaaaaaaa02', 9)] } },
    )
    await w.loop.cycle()
    expect(w.queries.map(q => q.cursor)).toEqual([0, 5])
    expect(w.side().cursor).toBe(9)
    expect(w.book().tasks.map(t => t.id).sort()).toEqual(['t-aaaaaaaa01', 't-aaaaaaaa02'])
  })

  test('the 60 s timer runs the next cycle; board.changed (wake) runs one at once, and wakes during a cycle coalesce into one more', async () => {
    const w = fakes()
    w.loop.start()
    await w.loop.cycle() // joins the first
    expect(w.timers.filter(t => t.live)).toHaveLength(1)
    expect(w.timers.filter(t => t.live)[0]!.at - w.now()).toBe(PULL_INTERVAL_MS)
    const before = w.calls.length
    w.loop.wake()
    await new Promise(r => setTimeout(r, 0))
    expect(w.calls.length).toBeGreaterThan(before)
    w.loop.stop()
    expect(w.timers.every(t => !t.live)).toBe(true)
  })
})

describe('retry by class (01 §1)', () => {
  test('a network failure keeps the batch: the same batchId and bytes go out again, with a fresh clientTime', async () => {
    const w = fakes()
    createTaskLocally(w)
    w.script.ops.push(() => 'throw')
    const first = await w.loop.cycle()
    expect(first).toBe(1000) // 1 s base, no jitter
    expect(w.side().inflight).toBeDefined()
    w.advance(first)
    await w.loop.cycle()
    expect(w.posted).toHaveLength(2)
    expect(w.posted[1]!.batchId).toBe(w.posted[0]!.batchId)
    expect(JSON.stringify(w.posted[1]!.ops)).toBe(JSON.stringify(w.posted[0]!.ops))
    expect(w.posted[1]!.clientTime).not.toBe(w.posted[0]!.clientTime)
    expect(w.side().inflight).toBeUndefined()
  })

  test('5xx backs off exponentially up to the cap; a success resets it', async () => {
    const w = fakes()
    createTaskLocally(w)
    const delays: number[] = []
    for (let i = 0; i < 4; i++) {
      w.script.ops.push(() => ({ status: 503 }))
      delays.push(await w.loop.cycle())
    }
    expect(delays).toEqual([1000, 2000, 4000, 8000])
    await w.loop.cycle() // default fake answers `duplicate`
    w.local(st => { st.book.tasks[0]!.title = 'x' })
    w.local(st => editEntity(w.ctx, st, 'task', TASK, t => { t.priority = 'high' }, { person: true }, T0))
    w.script.ops.push(() => ({ status: 503 }))
    expect(await w.loop.cycle()).toBe(1000)
  })

  test('429 waits at least Retry-After', async () => {
    const w = fakes()
    createTaskLocally(w)
    w.script.ops.push(() => ({ status: 429, retryAfterS: 90 }))
    expect(await w.loop.cycle()).toBe(90_000)
  })

  test('401 is parked as unauthorized and retried on the pull interval, never in a tight loop', async () => {
    const w = fakes()
    w.script.board.push({ status: 401 })
    expect(await w.loop.cycle()).toBe(PULL_INTERVAL_MS)
    expect(w.loop.state()).toBe('unauthorized')
  })

  test('a 400 invalid_body is NOT retried unchanged: the batch goes to "not sent"', async () => {
    const w = fakes()
    createTaskLocally(w)
    w.script.ops.push(() => ({ status: 400, body: { error: 'invalid_body', field: 'ops' } }))
    await w.loop.cycle()
    expect(w.posted).toHaveLength(1)
    expect(w.side().inflight).toBeUndefined()
    expect(w.side().notSent.map(n => [n.id, n.reason])).toEqual([[TASK, 'invalid_body']])
    expect(w.events.some(e => e.type === 'not_sent' && e.reason === 'invalid_body')).toBe(true)
  })

  test('413 shrinks the limits the Cloud states and the same ops are re-framed smaller', async () => {
    const w = fakes()
    w.local(st => {
      seedTask(st as never)
      for (let i = 0; i < 6; i++) { seedSubtask(st as never, {}, `s-bbbbbbbb0${i}`); queueCreate(w.ctx, st, 'subtask', `s-bbbbbbbb0${i}`, { person: true }, T0) }
    })
    w.script.ops.push(() => ({ status: 413, body: { error: 'body_too_large', maxOps: 2, maxBodyBytes: 1_048_576 } }))
    await w.loop.cycle()
    expect(w.posted[0]!.ops).toHaveLength(6)
    expect(w.posted.slice(1).every(r => r.ops.length <= 2)).toBe(true)
    expect(w.posted.slice(1).flatMap(r => r.ops.map(o => o.id)).sort()).toEqual([0, 1, 2, 3, 4, 5].map(i => `s-bbbbbbbb0${i}`))
  })
})

describe('gates (§3.1, §6.3)', () => {
  test('board_denied: stop, everything waiting is listed as not sent, the loop parks; recheck re-attaches without a new adoption', async () => {
    const w = fakes()
    createTaskLocally(w)
    w.script.ops.push(() => ({ status: 403, body: { error: 'board_denied', reason: 'seat' } }))
    await w.loop.cycle()
    expect(w.loop.state()).toBe('detached')
    expect(w.side().detached).toBe(true)
    expect(queued(w)).toEqual([])
    expect(w.side().notSent.map(n => n.reason)).toEqual(['board_denied'])
    // 200 again: re-attached, the pull resumes from its cursor, the "not sent" entries stay listed
    w.advance(PULL_INTERVAL_MS) // §14.3: a parked loop re-checks no faster than 60 s
    await w.loop.cycle() // the park left `needState` set: GET /board answers 200 and re-attaches
    expect(w.side().detached).toBe(false)
    expect(w.loop.state()).toBe('idle')
    expect(w.side().notSent).toHaveLength(1)
  })

  test('flow_disabled pauses (local edits keep queueing); a later 200 resumes and drains', async () => {
    const w = fakes()
    createTaskLocally(w)
    w.script.board.push({ status: 403, body: { error: 'flow_disabled' } })
    await w.loop.cycle()
    expect(w.loop.state()).toBe('paused')
    expect(w.posted).toHaveLength(0)
    expect(queued(w)).toHaveLength(1)
    w.advance(PULL_INTERVAL_MS)
    await w.loop.cycle()
    expect(w.posted).toHaveLength(1)
    expect(queued(w)).toEqual([])
  })

  test('adoption not chosen yet (adoption: null, or 409): wait, nothing is sent or pulled', async () => {
    const w = fakes()
    createTaskLocally(w)
    w.script.board.push({ status: 200, body: { ...BOARD_OK, adoption: null } })
    await w.loop.cycle()
    expect(w.loop.state()).toBe('waiting_adoption')
    expect(w.calls).toEqual(['board'])
    w.script.ops.push(() => ({ status: 409, body: { error: 'adoption_pending' } }))
    await w.loop.cycle() // adoption chosen now: sends, the Cloud still says pending
    expect(w.loop.state()).toBe('waiting_adoption')
    expect(queued(w).length + (w.side().inflight?.ops.length ?? 0)).toBe(1)
  })

  test('without board.write: pulls continue, every op goes to not sent (read_only)', async () => {
    const w = fakes()
    createTaskLocally(w)
    w.script.board.push({ status: 200, body: { ...BOARD_OK, permissions: ['board.read'] } })
    await w.loop.cycle()
    expect(w.loop.state()).toBe('read_only')
    expect(w.posted).toHaveLength(0)
    expect(w.calls).toContain('changes')
    expect(w.side().notSent.map(n => n.reason)).toEqual(['read_only'])
  })
})

describe('410 and the full snapshot (§5.4)', () => {
  test('cursor_expired → full=1 from 0 on every page → prune what the snapshot lacks → cursor = max(last, forgottenThrough)', async () => {
    const w = fakes()
    w.local(st => {
      seedTask(st as never)
      seedSubtask(st as never)
      st.side.cursor = 50
      st.side.fields[`task:${TASK}`] = { title: 3 } // known to the board before
      st.side.fields[`subtask:s-9f2c1a7e30`] = { title: 3 }
    })
    w.script.changes.push(
      { status: 410, body: { error: 'cursor_expired', forgottenThrough: 80 } },
      { status: 200, body: { cursor: 60, more: false, entities: [entityOf({ op: 'create', kind: 'task', id: TASK, at: T0, actor: { kind: 'person' }, fields: { title: 'Sync do quadro', statusGroup: { status: 'todo', blockedReason: null, deliveredAt: null } } }, 60)] } },
    )
    await w.loop.cycle()
    expect(w.queries).toEqual([{ cursor: 50, limit: 200 }, { cursor: 0, limit: 200, full: 1 }])
    expect(w.book().subtasks).toHaveLength(0) // not in the snapshot, nothing pending: pruned to the local trash
    expect(w.side().trash.some(t => t.entity.id === 's-9f2c1a7e30')).toBe(true)
    expect(w.book().tasks).toHaveLength(1)
    expect(w.side().cursor).toBe(80)
    expect(w.events.some(e => e.type === 'snapshot')).toBe(true)
  })

  test('a Cloud that keeps answering 410 cannot trap the loop: it stops and backs off', async () => {
    const w = fakes()
    w.local(st => { st.side.cursor = 5 })
    for (let i = 0; i < 6; i++) w.script.changes.push({ status: 410, body: { error: 'cursor_expired', forgottenThrough: 9 } })
    const delay = await w.loop.cycle()
    expect(delay).toBeGreaterThanOrEqual(1000)
    expect(w.queries.length).toBeLessThanOrEqual(4)
  })

  test('a refused delete brings the entity back and the next pull is a full snapshot', async () => {
    const w = fakes()
    w.local(st => {
      seedTask(st as never)
      st.side.fields[`task:${TASK}`] = { title: 3 }
      st.side.cursor = 30
    })
    w.local(st => queueDelete(w.ctx, st, 'task', TASK, { person: true }, T0))
    expect(w.book().tasks).toHaveLength(0)
    w.script.ops.push(req => ({ status: 200, body: { rev: 40, clockSkewMs: 0, results: [{ index: 0, id: TASK, status: 'refused', reason: 'changed_since' }] } }))
    await w.loop.cycle()
    expect(w.book().tasks).toHaveLength(1)
    expect(w.queries.at(-1)).toMatchObject({ full: 1 })
    expect(w.side().notSent[0]).toMatchObject({ op: 'delete', reason: 'changed_since' })
  })
})

describe('§2.2 N1 · marks are derived before EVERY projection (QA phase 1, rule 1)', () => {
  test('a card the engine files AFTER the book was loaded never leaks its held title, through any queueing door', async () => {
    const w = fakes()
    w.local(st => {
      seedTask(st as never)
      // the engine filed this card after the load: a `p-<hex>` title, no ownerRequest, no mark
      seedSubtask(st as never, { title: 'Pedido de login p-0123456789ab', notes: 'texto privado do dono' })
      queueCreate(w.ctx, st, 'subtask', 's-9f2c1a7e30', { system: 'engine' }, T0)
    })
    await w.loop.cycle()
    expect(JSON.stringify(w.posted)).not.toContain('Pedido de login')
    expect(JSON.stringify(w.posted)).not.toContain('texto privado')
    expect(w.book().subtasks[0]).toMatchObject({ textFrom: 'ownerRequest' }) // and the mark is persisted
  })

  test('layer 1 (projection): an unmarked pedido card projected on its own sends no title or notes', () => {
    const w = fakes()
    w.local(st => {
      seedTask(st as never)
      seedSubtask(st as never, { title: 'Pedido de login p-0123456789ab', notes: 'texto privado' })
      const out = projectRecord(w.ctx, st, 'subtask', { data: st.book.subtasks[0]!, taskId: TASK } as never)
      expect(out.title).toBeUndefined()
      expect(out.notes).toBeUndefined()
      expect(out.textFrom).toBe('request')
    })
  })

  test('layer 2 (queueing): an event quoting ANOTHER unmarked card\'s title is neutralised even though that card is not projected', () => {
    const w = fakes()
    w.local(st => {
      seedTask(st as never)
      seedSubtask(st as never, { title: 'Pedido de login p-0123456789ab', notes: 'texto privado' })
      st.book.events.push({ id: 'e-aaaaaaaa01', taskId: TASK, at: T0, actor: 'x', kind: 'note', detail: 'Pedido de login p-0123456789ab' } as never)
      queueCreate(w.ctx, st, 'event', 'e-aaaaaaaa01', { system: 'engine' }, T0)
      expect(JSON.stringify(st.side.outbox)).not.toContain('Pedido de login')
    })
  })

  test('layer 3 (loop): a cycle persists the marks of cards filed after the load, even with nothing queued', async () => {
    const w = fakes()
    w.local(st => {
      seedTask(st as never)
      seedSubtask(st as never, { title: 'Pedido de login p-0123456789ab' })
    })
    await w.loop.cycle()
    expect(w.book().subtasks[0]).toMatchObject({ textFrom: 'ownerRequest' })
  })

  test('an engine-linked card (ctx.engineLinked) is marked on the next edit', () => {
    const w = fakes()
    const ctx = { ...w.ctx, engineLinked: () => new Set(['s-9f2c1a7e30']) }
    w.local(st => {
      seedTask(st as never)
      seedSubtask(st as never, { title: 'Corrigir o login', notes: 'detalhe do pedido' })
      editEntity(ctx, st, 'subtask', 's-9f2c1a7e30', s => { s.priority = 'high' }, { person: true }, T0)
      expect(JSON.stringify(st.side.outbox)).not.toContain('Corrigir o login')
      expect(st.book.subtasks[0]).toMatchObject({ textFrom: 'ownerRequest' })
    })
  })
})

describe('§2.2 rule 4 · the clock is the machine\'s local zone', () => {
  test('localHhmm reads the process zone, not UTC', () => {
    const iso = '2026-12-09T14:02:00.000Z'
    const d = new Date(iso)
    expect(localHhmm(iso)).toBe(`${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`)
  })
})

describe('answers too large to read (response_too_large)', () => {
  const TOO_LARGE: HttpReply<never> = { status: 0, tooLarge: true }
  const dup = (req: BoardOpsRequest): HttpReply<any> => ({ status: 200, body: { rev: 1, clockSkewMs: 0, results: req.ops.map((o, i) => ({ index: i, id: o.id, status: 'duplicate' })) } })
  const six = (w: ReturnType<typeof fakes>) => w.local(st => {
    seedTask(st as never)
    for (let i = 0; i < 6; i++) { seedSubtask(st as never, {}, `s-bbbbbbbb0${i}`); queueCreate(w.ctx, st, 'subtask', `s-bbbbbbbb0${i}`, { person: true }, T0) }
  })

  test('a batch whose answer is too large is halved down until it reads; every op goes out, the pull still runs', async () => {
    const w = fakes()
    six(w)
    w.script.ops.push(() => TOO_LARGE, () => TOO_LARGE)
    await w.loop.cycle()
    expect(w.posted.map(r => r.ops.length).slice(0, 3)).toEqual([6, 3, 2]) // 6 subtask creates, then halves
    expect(w.posted.slice(2).flatMap(r => r.ops.map(o => o.id)).length).toBeGreaterThanOrEqual(6)
    expect(queued(w)).toEqual([])
    expect(w.calls.at(-1)).toBe('changes')
    expect(w.events.some(e => e.type === 'reply_too_large' && e.outcome === 'halved')).toBe(true)
  })

  test('a lone op whose answer can never be read is parked as not sent; the others are sent and the pull runs', async () => {
    const w = fakes()
    six(w)
    const BAD = 's-bbbbbbbb03'
    for (let i = 0; i < 30; i++) w.script.ops.push(req => (req.ops.some(o => o.id === BAD) ? TOO_LARGE : dup(req)))
    await w.loop.cycle()
    expect(queued(w)).toEqual([])
    expect(w.side().inflight).toBeUndefined()
    expect(w.side().notSent.filter(n => n.reason === 'response_too_large').map(n => n.id)).toEqual([BAD])
    expect(w.events.some(e => e.type === 'reply_too_large' && e.outcome === 'parked')).toBe(true)
    expect(w.calls.at(-1)).toBe('changes')
  })

  test('a changes page too large halves `limit` down to 1; a lone unreadable entity waits (backoff, a clear event) instead of sticking silently', async () => {
    const w = fakes()
    w.script.changes.push(TOO_LARGE, TOO_LARGE, { status: 200, body: EMPTY_PAGE })
    await w.loop.cycle()
    expect(w.queries.map(q => q.limit)).toEqual([200, 100, 50])
    const stuck = fakes()
    for (let i = 0; i < 12; i++) stuck.script.changes.push(TOO_LARGE)
    const delay = await stuck.loop.cycle()
    expect(stuck.queries.map(q => q.limit).at(-1)).toBe(1)
    expect(stuck.events.some(e => e.type === 'reply_too_large' && e.what === 'pull' && e.outcome === 'stuck')).toBe(true)
    expect(delay).toBeGreaterThan(0)
  })

  test('B5: the halves of a cut batch go out after a pull + rebuild, so a label another machine removed is not added back', async () => {
    const w = fakes()
    w.local(st => {
      seedTask(st as never, { labels: ['a'] })
      st.side.fields[`task:${TASK}`] = { title: 4, priority: 5, labels: 6 }
      st.side.sets[`task:${TASK}`] = { labels: { a: 6 } }
      editEntity(w.ctx, st as never, 'task', TASK, (t: any) => { t.labels = ['a', 'b'] }, { person: true }, T0)
      seedSubtask(st as never, {}, 's-bbbbbbbb00')
      queueCreate(w.ctx, st as never, 'subtask', 's-bbbbbbbb00', { person: true }, T0)
    })
    const by = { userId: 'usr_bru', machineId: 'mch_bru01', actor: { kind: 'person' as const } }
    // another machine removed `b` (and left `a`) AFTER our edit: the field is newer than the op
    const theirs: Entity = { kind: 'task', id: TASK, rev: 20, createdRev: 1, createdBy: by, fields: { labels: { v: ['a'], rev: 20, at: '2099-01-01T00:00:00.000Z', by, items: { a: 6 } } } }
    w.script.ops.push(() => TOO_LARGE)
    w.script.changes.push({ status: 200, body: { cursor: 20, more: false, entities: [theirs] } })
    await w.loop.cycle()
    const sent = w.posted.flatMap(r => r.ops).filter(o => o.kind === 'task' && o.sets?.labels)
    expect(sent.length).toBe(2)
    expect(sent[0]!.sets!.labels!.add).toEqual(['b']) // the batch that was cut still carried it
    expect(sent[1]!.sets!.labels!.add ?? []).toEqual([]) // the resent half no longer does
    expect(w.calls.slice(0, 4)).toEqual(['board', 'ops', 'changes', 'ops'])
  })

  test('limit and opsCap recover: they double back after clean rounds, up to the original', async () => {
    const w = fakes()
    six(w)
    w.script.ops.push(() => TOO_LARGE, () => TOO_LARGE, () => TOO_LARGE) // 6 -> 3 -> 2 -> 1
    await w.loop.cycle()
    const sizes = w.posted.map(r => r.ops.length)
    expect(sizes.slice(0, 4)).toEqual([6, 3, 2, 1])
    expect(Math.max(...sizes.slice(4))).toBeGreaterThan(1) // the cap grew back once batches read cleanly
    const p = fakes()
    p.script.changes.push(TOO_LARGE, TOO_LARGE, TOO_LARGE, TOO_LARGE)
    const page = (more: boolean): HttpReply<any> => ({ status: 200, body: { cursor: 1, more, entities: [] } })
    p.script.changes.push(page(true), page(true), page(true), page(true), page(false))
    await p.loop.cycle()
    expect(p.queries.map(q => q.limit)).toEqual([200, 100, 50, 25, 12, 12, 24, 24, 48])
  })

  test('B4: a lone unreadable entity surfaces as a stuck event the host can show', async () => {
    const w = fakes()
    for (let i = 0; i < 12; i++) w.script.changes.push(TOO_LARGE)
    await w.loop.cycle()
    expect(w.events.filter(e => e.type === 'reply_too_large' && e.what === 'pull' && e.outcome === 'stuck')).toHaveLength(1)
  })
  test('M1: a pull that cannot complete (stuck) does not freeze the cut batch: the halving goes on, the good ops go out, only the bad one is parked', async () => {
    const w = fakes()
    six(w)
    const BAD = 's-bbbbbbbb03'
    for (let i = 0; i < 200; i++) w.script.ops.push(req => (req.ops.some(o => o.id === BAD) ? TOO_LARGE : dup(req)))
    for (let i = 0; i < 400; i++) w.script.changes.push(TOO_LARGE) // the same entity is unreadable on the pull too
    for (let c = 0; c < 5; c++) { await w.loop.cycle(); w.advance(3_600_000) }
    const goodSent = new Set(w.posted.filter(r => !r.ops.some(o => o.id === BAD)).flatMap(r => r.ops.map(o => o.id)))
    expect(goodSent.size).toBe(5)
    expect(w.posted.map(r => r.ops.length).slice(0, 7)).toEqual([6, 3, 3, 2, 1, 1, 1])
    expect(w.side().inflight).toBeUndefined()
    expect(queued(w)).toEqual([])
    expect(w.side().notSent.filter(n => n.reason === 'response_too_large').map(n => n.id)).toEqual([BAD])
  })

  test('B6: a too-large NON-2xx answer (a proxy 502) applied nothing: the batch is retried as it was and the add is not dropped', async () => {
    const w = fakes()
    w.local(st => {
      seedTask(st as never, { labels: ['a'] })
      st.side.fields[`task:${TASK}`] = { title: 4, priority: 5, labels: 6 }
      st.side.sets[`task:${TASK}`] = { labels: { a: 6 } }
      editEntity(w.ctx, st as never, 'task', TASK, (t: any) => { t.labels = ['a', 'b'] }, { person: true }, T0)
      seedSubtask(st as never, {}, 's-bbbbbbbb00')
      queueCreate(w.ctx, st as never, 'subtask', 's-bbbbbbbb00', { person: true }, T0)
    })
    const by = { userId: 'usr_bru', machineId: 'mch_bru01', actor: { kind: 'person' as const } }
    const theirs: Entity = { kind: 'task', id: TASK, rev: 20, createdRev: 1, createdBy: by, fields: { labels: { v: ['a'], rev: 20, at: '2099-01-01T00:00:00.000Z', by, items: { a: 6 } } } }
    w.script.ops.push(() => ({ status: 502, tooLarge: true }))
    w.script.changes.push({ status: 200, body: { cursor: 20, more: false, entities: [theirs] } })
    await w.loop.cycle()
    expect(w.calls).not.toContain('changes') // no rebuild: nothing was applied
    expect(w.side().inflight).toBeDefined() // retried later, same batch
    w.advance(3_600_000)
    await w.loop.cycle()
    expect(w.posted[1]!.batchId).toBe(w.posted[0]!.batchId)
    expect(w.posted[1]!.ops.some(o => o.kind === 'task' && o.sets?.labels?.add?.includes('b'))).toBe(true)
  })

  // the real path: the transport THROWS a CappedBodyError that carries the HTTP status (not a pre-built `tooLarge` reply)
  const capped = (status: number) => () => { throw new CappedBodyError('response_too_large', status) }

  test('B6 (real path): a CappedBodyError carrying HTTP 502 is retried as it was, with no pull or rebuild and the add kept', async () => {
    const w = fakes()
    w.local(st => {
      seedTask(st as never, { labels: ['a'] })
      st.side.fields[`task:${TASK}`] = { title: 4, priority: 5, labels: 6 }
      st.side.sets[`task:${TASK}`] = { labels: { a: 6 } }
      editEntity(w.ctx, st as never, 'task', TASK, (t: any) => { t.labels = ['a', 'b'] }, { person: true }, T0)
      seedSubtask(st as never, {}, 's-bbbbbbbb00')
      queueCreate(w.ctx, st as never, 'subtask', 's-bbbbbbbb00', { person: true }, T0)
    })
    w.script.ops.push(capped(502) as never)
    await w.loop.cycle()
    expect(w.calls).not.toContain('changes')
    w.advance(3_600_000)
    await w.loop.cycle()
    expect(w.posted[1]!.batchId).toBe(w.posted[0]!.batchId)
    expect(w.posted[1]!.ops.length).toBe(w.posted[0]!.ops.length)
    expect(w.posted[1]!.ops.some(o => o.kind === 'task' && o.sets?.labels?.add?.includes('b'))).toBe(true)
  })

  test('B6 (real path): a CappedBodyError carrying HTTP 200 still takes the applied path (pull, rebuild, halve)', async () => {
    const w = fakes()
    six(w)
    w.script.ops.push(capped(200) as never)
    await w.loop.cycle()
    expect(w.calls).toContain('changes')
    expect(w.posted.map(r => r.ops.length).slice(0, 2)).toEqual([6, 3])
  })

  test('B6 (real path): every POST a huge 502 means one POST per cycle (backoff), never a hot loop, and nothing is dropped', async () => {
    const w = fakes()
    six(w)
    for (let i = 0; i < 100; i++) w.script.ops.push(capped(502) as never)
    for (let c = 0; c < 4; c++) { await w.loop.cycle(); w.advance(3_600_000) }
    expect(w.calls.filter(c => c === 'ops').length).toBe(4)
    expect(w.side().notSent.length).toBe(0)
    expect(w.side().inflight?.ops.length).toBe(6)
  })
})
