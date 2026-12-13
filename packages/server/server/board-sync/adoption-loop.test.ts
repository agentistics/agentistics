/** U8 phase 3b · M7: the adoption steps of the loop (05 §6.2/§6.3) — order, persistence between steps, resume, `fresh`, re-pair. */
import { describe, expect, test } from 'bun:test'
import type { TaskBook } from '../sessions/task-model'
import { createBoardSyncLoop, type AdoptionPort, type BoardTransport, type HttpReply, type LoopEvent } from './loop'
import { newSidecar, type Sidecar } from './local'
import type { BoardChanges, BoardOpsRequest, BoardState } from './wire'
import { context, emptyBook, seedTask, state, TASK, entityOf, opOf, T0 } from './world.testing'

const BOARD = (adoption: 'merge' | 'fresh' | null): BoardState => ({
  workspaceId: 'ws_1', personal: false, rev: 0, adoption, permissions: ['board.read', 'board.write'], people: [{ userId: 'usr_ana', name: 'Ana' }],
})
const EMPTY: BoardChanges = { cursor: 0, more: false, entities: [] }

function rig(opts: { adoption: 'merge' | 'fresh' | null; book?: TaskBook; side?: Sidecar; machineId?: string; capture?: boolean; duringPull?: (book: TaskBook) => void }) {
  let book = opts.book ?? emptyBook()
  let side: Sidecar | null = opts.side ?? null
  const calls: string[] = []
  const queries: { cursor: number; limit: number; full?: 1 }[] = []
  const posted: BoardOpsRequest[] = []
  const changes: (HttpReply<any> | 'throw')[] = []
  const events: LoopEvent[] = []
  const prepared: string[] = []
  const transport: BoardTransport = {
    async getBoard() { calls.push('board'); return { status: 200, body: BOARD(opts.adoption) } },
    async getChanges(q) {
      calls.push('changes'); queries.push(q)
      opts.duringPull?.(book)
      const r = changes.length ? changes.shift()! : ({ status: 200, body: EMPTY } as HttpReply<any>)
      if (r === 'throw') throw new Error('offline')
      return r
    },
    async postOps(req) {
      calls.push('ops'); posted.push(structuredClone(req))
      return { status: 200, body: { rev: 1, clockSkewMs: 0, results: req.ops.map((o, i) => ({ index: i, id: o.id, status: 'duplicate' })) } }
    },
  }
  const ctx = context({ machineId: opts.machineId ?? 'mch_ana01' })
  const adoption: AdoptionPort = {
    workspaceId: 'ws_1',
    registry: () => [],
    async prepareBook(mode) { prepared.push(mode); if (mode === 'fresh') book = emptyBook() },
  }
  const loop = createBoardSyncLoop({
    book: { async transactBook(fn) { const copy = structuredClone(book); const out = await fn(copy); book = copy; return out } },
    side: { async update(init, fn) { const copy = structuredClone(side ?? init()); const out = await fn(copy); side = copy; return out } },
    context: () => ctx,
    transport,
    adoption,
    capture: opts.capture,
    clock: { now: () => Date.parse('2026-12-09T09:00:00.000Z'), after: () => () => {} },
    onEvent: e => events.push(e),
  })
  return { loop, calls, queries, posted, changes, events, prepared, side: () => side!, book: () => book }
}

const localBook = (): TaskBook => { const s = state(); seedTask(s); return s.book }

describe('M7 · adoption in the loop', () => {
  test('capture starts from the prepared baseline: initial local entities are not queued before the adoption pull', async () => {
    const r = rig({ adoption: 'merge', book: localBook(), capture: true })
    r.changes.push('throw')
    await r.loop.cycle()
    expect(r.side().adoption?.phase).toBe('prepared')
    expect(r.side().outbox).toHaveLength(0)
    expect(r.side().shadow?.[`task:${TASK}`]).toBeDefined()
    await r.loop.cycle()
    expect(r.posted.flatMap(b => b.ops).filter(o => o.kind === 'task' && o.op === 'create')).toHaveLength(1)
  })

  test('an edit to an entity with revisions during the adoption pull is queued and survives the pull', async () => {
    const initial = state()
    seedTask(initial)
    const ctx = context()
    const remote = entityOf(opOf(ctx, initial, 'task', TASK, { person: true }, T0), 4)
    initial.side.fields[`task:${TASK}`] = { title: 2, statusGroup: 2 }
    const r = rig({ adoption: 'merge', book: initial.book, side: initial.side, capture: true, duringPull: b => {
      b.tasks[0]!.title = 'Edited while awaiting the network'
    } })
    r.changes.push({ status: 200, body: { cursor: 4, more: false, entities: [remote] } })
    await r.loop.cycle()
    expect(r.book().tasks[0]!.title).toBe('Edited while awaiting the network')
    expect(r.posted.flatMap(b => b.ops).filter(o => o.kind === 'task')).toMatchObject([{ op: 'patch', fields: { title: 'Edited while awaiting the network' }, base: { title: 2 } }])
  })
  test('merge: marks + idMap, then the FULL pull, then one create per local entity, then the normal push', async () => {
    const r = rig({ adoption: 'merge', book: localBook() })
    await r.loop.cycle()
    expect(r.prepared).toEqual(['merge'])
    expect(r.queries[0]).toEqual({ cursor: 0, full: 1, limit: 200 })
    expect(r.calls.indexOf('changes')).toBeLessThan(r.calls.indexOf('ops'))
    const sent = r.posted.flatMap(p => p.ops)
    expect(sent.some(o => o.op === 'create' && o.kind === 'task')).toBe(true)
    expect(r.side().adoption).toMatchObject({ mode: 'merge', workspaceId: 'ws_1', phase: 'done' })
    expect(r.events.filter(e => e.type === 'adoption').map(e => (e as any).phase)).toEqual(['prepared', 'pulled', 'done'])
  })

  test('adoption runs once: the next cycle neither prepares nor re-creates', async () => {
    const r = rig({ adoption: 'merge', book: localBook() })
    await r.loop.cycle()
    const posts = r.posted.length
    await r.loop.cycle()
    expect(r.prepared).toEqual(['merge'])
    expect(r.posted.length).toBe(posts)
  })

  test('interrupted after the preparation: the next cycle resumes at the pull and does not prepare again', async () => {
    const r = rig({ adoption: 'merge', book: localBook() })
    r.changes.push('throw')
    await r.loop.cycle()
    expect(r.side().adoption?.phase).toBe('prepared')
    expect(r.posted).toHaveLength(0)
    await r.loop.cycle()
    expect(r.prepared).toEqual(['merge'])
    expect(r.side().adoption?.phase).toBe('done')
    expect(r.posted.flatMap(p => p.ops).some(o => o.op === 'create' && o.kind === 'task')).toBe(true)
  })

  test('fresh: nothing local is sent, the board only fills the book', async () => {
    const r = rig({ adoption: 'fresh', book: localBook() })
    await r.loop.cycle()
    expect(r.prepared).toEqual(['fresh'])
    expect(r.queries[0]).toMatchObject({ cursor: 0, full: 1 })
    expect(r.posted).toHaveLength(0)
    expect(r.side().adoption?.phase).toBe('done')
  })

  test('re-pair into the same workspace with fresh: the sidecar restarts but the machine ids survive', async () => {
    const old = newSidecar('mch_old01')
    old.cursor = 40
    old.fields['task:t-x'] = { title: 3 }
    old.adoption = { mode: 'merge', workspaceId: 'ws_1', machineId: 'mch_old01', phase: 'done', at: '2026-12-01T00:00:00.000Z' }
    const r = rig({ adoption: 'fresh', side: old, machineId: 'mch_new02' })
    await r.loop.cycle()
    const side = r.side()
    expect(side.originMachineId).toBe('mch_old01')
    expect(side.machineIds).toEqual(expect.arrayContaining(['mch_old01', 'mch_new02']))
    expect(side.fields['task:t-x']).toBeUndefined()
    expect(side.adoption).toMatchObject({ mode: 'fresh', machineId: 'mch_new02', phase: 'done' })
  })

  test('re-pair with merge: the old bases are kept (it resumes), only entities that never got a rev are created', async () => {
    const old = newSidecar('mch_old01')
    old.fields[`task:${TASK}`] = { title: 3 }
    old.adoption = { mode: 'merge', workspaceId: 'ws_1', machineId: 'mch_old01', phase: 'done', at: '2026-12-01T00:00:00.000Z' }
    const r = rig({ adoption: 'merge', side: old, book: localBook(), machineId: 'mch_new02' })
    await r.loop.cycle()
    expect(r.side().fields[`task:${TASK}`]).toBeDefined()
    expect(r.posted.flatMap(p => p.ops).filter(o => o.op === 'create' && o.kind === 'task')).toHaveLength(0)
    expect(r.side().adoption?.machineId).toBe('mch_new02')
  })

  test('no adoption port: the loop behaves as before M7', async () => {
    const r = rig({ adoption: 'merge', book: localBook() })
    const bare = createBoardSyncLoop({
      book: { async transactBook(fn) { return fn(emptyBook()) } },
      side: { async update(init, fn) { return fn(init()) } },
      context: () => context(),
      transport: { async getBoard() { return { status: 200, body: BOARD('merge') } }, async getChanges() { return { status: 200, body: EMPTY } }, async postOps() { return { status: 200, body: { rev: 0, clockSkewMs: 0, results: [] } } } },
      clock: { now: () => 0, after: () => () => {} },
    })
    await bare.cycle()
    expect(r.prepared).toEqual([])
    expect(bare.state()).toBe('idle')
  })
})
