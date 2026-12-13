/** U8 phase 3 step 0 — the QA's phase-2 notes: A1 (held text at SEND time), M2 (invalid_cursor), M3 (surviving mutants), B1 (loop state). */
import { describe, expect, test } from 'bun:test'
import type { TaskBook } from '../sessions/task-model'
import { createBoardSyncLoop, PULL_INTERVAL_MS, type BoardTransport, type HttpReply, type LoopEvent } from './loop'
import { discard, editEntity, nextRequest, onResults, queueCreate, resend } from './outbox'
import { newSidecar, type NotSent, type Sidecar } from './local'
import { projectRecord } from './project'
import { getRecord } from './book'
import type { BoardChanges, BoardOpsRequest, BoardState } from './wire'
import { context, emptyBook, entityOf, seedTask, state, T0, TASK } from './world.testing'

const BOARD_OK: BoardState = {
  workspaceId: 'ws_1', personal: false, rev: 0, adoption: 'merge', permissions: ['board.read', 'board.write'],
  people: [{ userId: 'usr_ana', name: 'Ana' }],
}
const EMPTY_PAGE: BoardChanges = { cursor: 0, more: false, entities: [] }
const HELD = 'Corrigir o login do cliente X'

function fakes(book: TaskBook = emptyBook()) {
  let side: Sidecar | null = null
  let nowMs = Date.parse('2026-12-09T09:00:00.000Z')
  const calls: string[] = []
  const posted: BoardOpsRequest[] = []
  const queries: { cursor: number; limit: number; full?: 1 }[] = []
  const script = {
    board: [] as (HttpReply<any> | 'throw')[],
    ops: [] as ((r: BoardOpsRequest) => HttpReply<any>)[],
    changes: [] as HttpReply<any>[],
  }
  const take = <T>(q: T[], fallback: T): T => (q.length ? q.shift()! : fallback)
  const transport: BoardTransport = {
    async getBoard() {
      calls.push('board')
      const r = take(script.board, { status: 200, body: BOARD_OK } as HttpReply<any> | 'throw')
      if (r === 'throw') throw new Error('offline')
      return r
    },
    async getChanges(q) { calls.push('changes'); queries.push(q); return take(script.changes, { status: 200, body: EMPTY_PAGE }) },
    async postOps(req) {
      calls.push('ops'); posted.push(structuredClone(req))
      return take(script.ops, (r: BoardOpsRequest) => ({ status: 200, body: { rev: 1, clockSkewMs: 0, results: r.ops.map((o, i) => ({ index: i, id: o.id, status: 'duplicate' })) } }))(req)
    },
  }
  const events: LoopEvent[] = []
  const ctx = context()
  const delays: number[] = []
  const loop = createBoardSyncLoop({
    book: { async transactBook(fn) { const copy = structuredClone(book); const out = await fn(copy); book = copy; return out } },
    side: { async update(init, fn) { const copy = structuredClone(side ?? init()); const out = await fn(copy); side = copy; return out } },
    context: () => ctx,
    transport,
    clock: { now: () => nowMs, after: (ms) => { delays.push(ms); return () => {} } },
    onEvent: e => events.push(e),
  })
  return {
    loop, ctx, calls, posted, queries, script, events, delays,
    book: () => book, side: () => side!,
    advance(ms: number) { nowMs += ms },
    local(fn: (st: { book: TaskBook; side: Sidecar }) => void) { side ??= newSidecar(ctx.machineId); fn({ book, side }) },
    setSide(s: Sidecar) { side = s },
  }
}

// ── A1 ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

describe('A1 · a held text never leaves, whenever the mark arrives', () => {
  test('a create queued BEFORE the engine linked the card goes out with textFrom and no title', () => {
    const linked = new Set<string>()
    const ctx = context({ engineLinked: () => linked })
    const s = state()
    seedTask(s, { title: HELD, detail: 'detalhe do pedido' })
    queueCreate(ctx, s, 'task', TASK, { person: true }, T0)
    expect(s.side.outbox[0]!.op.fields?.title).toBe(HELD) // not marked yet: that is the leak window
    linked.add(TASK)
    const next = nextRequest(ctx, s, T0)
    if (next.kind !== 'send') throw new Error('no send')
    const f = next.request.ops[0]!.fields!
    expect(f.title).toBeUndefined()
    expect(f.detail).toBeUndefined()
    expect(f.textFrom).toBe('request')
    expect(JSON.stringify(next.request)).not.toContain(HELD)
  })

  test('a pending patch of a title that became held is dropped; one with other fields keeps them', () => {
    const linked = new Set<string>()
    const ctx = context({ engineLinked: () => linked })
    const s = state()
    seedTask(s, { title: 'antes' })
    s.side.fields[`task:${TASK}`] = { title: 3, priority: 3 }
    editEntity(ctx, s, 'task', TASK, t => { t.title = HELD }, { person: true }, T0)
    editEntity(ctx, s, 'task', TASK, t => { t.priority = 'high' }, { person: true }, T0)
    linked.add(TASK)
    const next = nextRequest(ctx, s, T0)
    if (next.kind !== 'send') throw new Error('no send')
    expect(JSON.stringify(next.request)).not.toContain(HELD)
    expect(next.request.ops.map(o => Object.keys(o.fields ?? {}))).toEqual([['priority']])
  })

  test('only a held title: the patch disappears and nothing is sent', () => {
    const linked = new Set<string>()
    const ctx = context({ engineLinked: () => linked })
    const s = state()
    seedTask(s, { title: 'antes' })
    s.side.fields[`task:${TASK}`] = { title: 3 }
    editEntity(ctx, s, 'task', TASK, t => { t.title = HELD }, { person: true }, T0)
    linked.add(TASK)
    expect(nextRequest(ctx, s, T0).kind).toBe('idle')
    expect(s.side.outbox).toHaveLength(0)
  })

  test('resend of a non-create "not sent" entry is re-checked when the batch is cut', () => {
    const linked = new Set<string>([TASK])
    const ctx = context({ engineLinked: () => linked })
    const s = state()
    seedTask(s, { title: HELD })
    const entry: NotSent = {
      kind: 'task', id: TASK, op: 'patch', reason: 'read_only', at: T0,
      retry: { op: 'patch', kind: 'task', id: TASK, at: T0, actor: { kind: 'person' }, base: { title: 0, priority: 0 }, fields: { title: HELD, priority: 'high' } },
    }
    s.side.notSent.push(entry)
    resend(ctx, s, entry, T0)
    const next = nextRequest(ctx, s, T0)
    if (next.kind !== 'send') throw new Error('no send')
    expect(JSON.stringify(next.request)).not.toContain(HELD)
    expect(next.request.ops[0]!.fields).toEqual({ priority: 'high' })
    expect(next.request.ops[0]!.base).toEqual({ priority: 0 })
  })

  test('resend of a refused create sends the entity as it is NOW (an edit made while it was listed included)', () => {
    const ctx = context()
    const s = state()
    seedTask(s, { title: 'velho' })
    queueCreate(ctx, s, 'task', TASK, { person: true }, T0)
    const first = nextRequest(ctx, s, T0)
    if (first.kind !== 'send') throw new Error('no send')
    s.side.notSent.push({ kind: 'task', id: TASK, op: 'create', reason: 'invalid_field', at: T0, retry: structuredClone(first.request.ops[0]!) })
    delete s.side.inflight
    s.book.tasks[0]!.title = 'novo'
    resend(ctx, s, s.side.notSent[0]!, '2026-12-09T10:00:00.000Z')
    const next = nextRequest(ctx, s, '2026-12-09T10:00:00.000Z')
    if (next.kind !== 'send') throw new Error('no send')
    expect(next.request.ops[0]!.fields?.title).toBe('novo')
    expect(next.request.ops[0]!.at).toBe('2026-12-09T10:00:00.000Z')
  })

  test('generated text that quotes a held title is neutralised at send time (blockedReason)', () => {
    const linked = new Set<string>()
    const ctx = context({ engineLinked: () => linked })
    const s = state()
    seedTask(s, { title: HELD })
    queueCreate(ctx, s, 'task', TASK, { person: true }, T0)
    // another card whose blockedReason quotes the held title, queued before the mark existed
    s.book.tasks.push({ id: 't-2222222222', title: 'Outra', status: 'blocked', blockedReason: `espera: ${HELD}`, createdAt: T0, updatedAt: T0 })
    queueCreate(ctx, s, 'task', 't-2222222222', { person: true }, T0)
    linked.add(TASK)
    const next = nextRequest(ctx, s, T0)
    if (next.kind !== 'send') throw new Error('no send')
    expect(JSON.stringify(next.request)).not.toContain(HELD)
  })

  test('an op already in flight is resent byte for byte (never re-sanitised)', () => {
    const linked = new Set<string>()
    const ctx = context({ engineLinked: () => linked })
    const s = state()
    seedTask(s, { title: HELD })
    queueCreate(ctx, s, 'task', TASK, { person: true }, T0)
    const a = nextRequest(ctx, s, T0)
    linked.add(TASK)
    const b = nextRequest(ctx, s, '2026-12-09T09:05:00.000Z')
    if (a.kind !== 'send' || b.kind !== 'send') throw new Error('no send')
    expect(JSON.stringify(b.request.ops)).toBe(JSON.stringify(a.request.ops))
  })
})

// ── M2 / B1 (loop) ──────────────────────────────────────────────────────────────────────────────────────────────────────────

describe('M2 · invalid_cursor after a restored server (§14.2)', () => {
  test('one snapshot, and the stale local forgottenThrough does not keep the next pull invalid', async () => {
    const w = fakes()
    const side = newSidecar('mch_ana01')
    side.cursor = 900
    side.forgottenThrough = 800
    w.setSide(side)
    w.script.board.push({ status: 200, body: { ...BOARD_OK, rev: 50, forgottenThrough: 0 } })
    w.script.changes.push({ status: 400, body: { error: 'invalid_cursor' } }, { status: 200, body: { cursor: 50, more: false, entities: [] } })
    await w.loop.cycle()
    expect(w.queries.map(q => `${q.cursor}${q.full ? ':full' : ''}`)).toEqual(['900', '0:full'])
    expect(w.side().cursor).toBe(50)
    expect(w.side().forgottenThrough).toBeUndefined()
    // the next ordinary pull asks 50, not 800
    await w.loop.cycle()
    expect(w.queries.at(-1)).toMatchObject({ cursor: 50 })
  })

  test('a server that keeps answering invalid_cursor cannot trap the loop in snapshots', async () => {
    const w = fakes()
    w.setSide({ ...newSidecar('mch_ana01'), cursor: 900 })
    for (let i = 0; i < 6; i++) w.script.changes.push({ status: 400, body: { error: 'invalid_cursor' } })
    const delay = await w.loop.cycle()
    expect(w.queries.length).toBeLessThanOrEqual(3)
    expect(delay).toBeGreaterThan(0)
  })
})

describe('B1 · the loop keeps the state a failure chose', () => {
  test('a 401 on push stays unauthorized (not overwritten by idle)', async () => {
    const w = fakes()
    w.local(st => { seedTask(st as never); queueCreate(w.ctx, st, 'task', TASK, { person: true }, T0) })
    w.script.ops.push(() => ({ status: 401, body: { error: 'unauthorized' } }))
    const delay = await w.loop.cycle()
    expect(w.loop.state()).toBe('unauthorized')
    expect(delay).toBe(PULL_INTERVAL_MS)
  })

  test('a 401 on pull stays unauthorized', async () => {
    const w = fakes()
    w.script.changes.push({ status: 401, body: { error: 'unauthorized' } })
    await w.loop.cycle()
    expect(w.loop.state()).toBe('unauthorized')
  })

  test('detached + GET /board 503: stays detached and the re-check is never faster than 60 s (§14.3)', async () => {
    const w = fakes()
    w.script.board.push({ status: 403, body: { error: 'board_denied' } })
    await w.loop.cycle()
    expect(w.loop.state()).toBe('detached')
    w.loop.recheck() // forced: the app started / flows changed
    w.script.board.push({ status: 503 })
    const delay = await w.loop.cycle()
    expect(w.loop.state()).toBe('detached')
    expect(delay).toBeGreaterThanOrEqual(PULL_INTERVAL_MS)
  })

  test('detached: a local write waking the loop does not hit GET /board before 60 s have passed', async () => {
    const w = fakes()
    w.script.board.push({ status: 403, body: { error: 'board_denied' } })
    await w.loop.cycle()
    const boards = () => w.calls.filter(c => c === 'board').length
    const before = boards()
    w.advance(5_000)
    const wait = await w.loop.cycle()
    expect(boards()).toBe(before)
    expect(w.loop.state()).toBe('detached')
    expect(wait).toBeGreaterThan(0)
    expect(wait).toBeLessThanOrEqual(PULL_INTERVAL_MS)
    w.advance(PULL_INTERVAL_MS)
    w.script.board.push({ status: 200, body: BOARD_OK })
    await w.loop.cycle()
    expect(boards()).toBe(before + 1)
    expect(w.loop.state()).toBe('idle')
  })

  test('detached honours Retry-After on the re-check (429)', async () => {
    const w = fakes()
    w.script.board.push({ status: 403, body: { error: 'board_denied' } })
    await w.loop.cycle()
    w.loop.recheck()
    w.script.board.push({ status: 429, retryAfterS: 300 })
    const delay = await w.loop.cycle()
    expect(delay).toBeGreaterThanOrEqual(300_000)
    expect(w.loop.state()).toBe('detached')
  })
})

// ── M3: the five mutants that survived ─────────────────────────────────────────────────────────────────────────────────────

describe('M3 · the five mutants the QA left alive', () => {
  test('markOne on a TASK projection: an unmarked pedido task projected on its own sends no title or detail', () => {
    const ctx = context()
    const s = state()
    seedTask(s, { title: 'Pedido do dono: refatorar', detail: 'texto do pedido', ownerRequest: { text: 'refatorar' } })
    const rec = getRecord(s.book, 'task', TASK)!
    const out = projectRecord(ctx, s, 'task', rec)
    expect(out.title).toBeUndefined()
    expect(out.detail).toBeUndefined()
    expect(out.textFrom).toBe('request')
  })

  test('resend of a refused create re-projects (it is not the old op)', () => {
    const ctx = context()
    const s = state()
    seedTask(s, { title: 'a' })
    const stale = { op: 'create' as const, kind: 'task' as const, id: TASK, at: T0, actor: { kind: 'person' as const }, fields: { title: 'VELHO' } }
    const entry: NotSent = { kind: 'task', id: TASK, op: 'create', reason: 'x', at: T0, retry: stale }
    s.side.notSent.push(entry)
    resend(ctx, s, entry, '2026-12-09T10:00:00.000Z')
    expect(s.side.notSent).toHaveLength(0)
    expect(s.side.outbox[0]!.op.fields?.title).toBe('a')
    expect(s.side.outbox[0]!.op.at).toBe('2026-12-09T10:00:00.000Z')
  })

  test('resend of a refused patch takes the CURRENT base and a new time; a delete takes seenRev = cursor', () => {
    const ctx = context()
    const s = state()
    seedTask(s)
    s.side.fields[`task:${TASK}`] = { priority: 7 }
    s.side.cursor = 55
    const patch: NotSent = { kind: 'task', id: TASK, op: 'patch', reason: 'read_only', at: T0, retry: { op: 'patch', kind: 'task', id: TASK, at: T0, actor: { kind: 'person' }, base: { priority: 1 }, fields: { priority: 'low' } } }
    const del: NotSent = { kind: 'task', id: TASK, op: 'delete', reason: 'read_only', at: T0, retry: { op: 'delete', kind: 'task', id: TASK, at: T0, actor: { kind: 'person' }, seenRev: 3 } }
    s.side.notSent.push(patch, del)
    resend(ctx, s, patch, 'T1')
    resend(ctx, s, del, 'T1')
    const [p, d] = s.side.outbox.map(x => x.op)
    expect(p).toMatchObject({ at: 'T1', base: { priority: 7 } })
    expect(d).toMatchObject({ at: 'T1', seenRev: 55 })
  })

  test('discard of a refused create sends it to the local trash; anything else asks for a full snapshot', () => {
    const s = state()
    seedTask(s)
    const create: NotSent = { kind: 'task', id: TASK, op: 'create', reason: 'x', at: T0 }
    const patch: NotSent = { kind: 'task', id: TASK, op: 'patch', reason: 'x', at: T0 }
    s.side.notSent.push(create, patch)
    expect(discard(s, patch, T0)).toEqual({ needsFullPull: true })
    expect(discard(s, create, T0)).toEqual({ needsFullPull: false })
    expect(s.book.tasks).toHaveLength(0)
    expect(s.side.trash).toHaveLength(1)
  })

  test('the 5 minute backoff ceiling holds however many failures pile up, and a success resets it', async () => {
    const w = fakes()
    w.script.board.push(...Array.from({ length: 30 }, () => ({ status: 503 }) as HttpReply<any>))
    const seen: number[] = []
    for (let i = 0; i < 30; i++) seen.push(await w.loop.cycle())
    expect(Math.max(...seen)).toBeLessThanOrEqual(300_000 * 1.25)
    expect(seen.slice(-5).every(d => d >= 300_000 * 0.75)).toBe(true)
    expect(seen[0]).toBeLessThan(2_000)
    // success resets
    w.script.board.push({ status: 200, body: BOARD_OK })
    await w.loop.cycle()
    w.script.changes.push({ status: 503 })
    expect(await w.loop.cycle()).toBeLessThan(2_000)
  })

  test('a duplicate result is NOT a loss', () => {
    const ctx = context()
    const s = state()
    seedTask(s)
    queueCreate(ctx, s, 'task', TASK, { person: true }, T0)
    const next = nextRequest(ctx, s, T0)
    if (next.kind !== 'send') throw new Error('no send')
    const report = onResults(ctx, s, { rev: 9, clockSkewMs: 0, results: [{ index: 0, id: TASK, status: 'duplicate', entity: entityOf(next.request.ops[0]!, 9) }] } as never, T0)
    expect(report.lost).toEqual([])
    expect(report.notSent).toBe(0)
  })

  test('a duplicate WITHOUT entity changes nothing locally and raises no base (§14.1)', () => {
    const ctx = context()
    const s = state()
    seedTask(s)
    queueCreate(ctx, s, 'task', TASK, { person: true }, T0)
    const n = nextRequest(ctx, s, T0)
    if (n.kind !== 'send') throw new Error('no send')
    const fields = JSON.stringify(s.side.fields)
    const book = JSON.stringify(s.book)
    onResults(ctx, s, { rev: 9, clockSkewMs: 0, results: [{ index: 0, id: TASK, status: 'duplicate' }] } as never, T0)
    expect(JSON.stringify(s.book)).toBe(book)
    expect(JSON.stringify(s.side.fields)).toBe(fields)
    expect(s.side.inflight).toBeUndefined()
  })
})
