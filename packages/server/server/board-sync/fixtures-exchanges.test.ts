/**
 * U8 phase 3c · M9: the four exchange fixtures of the contract (`board-state`, `board-changes-gone`, `board-ops-conflict`,
 * `board-ops-refused`) played against the CLIENT: their server answers are fed to the loop / the outbox, and what the client does
 * with each is what 05 §5.3 says it must. (`board-roundtrip.json` has its own two files.)
 */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createBoardSyncLoop, type BoardTransport } from './loop'
import { keyOf } from './local'
import { editEntity, nextRequest, onResults, queueCreate, queueDelete } from './outbox'
import type { BoardOpResult } from './wire'
import { context, emptyBook, state, T0 } from './world.testing'

const fixture = (name: string): { description: string; steps: { operation: string; query?: string; body?: any; expect: { status: number; subset?: any } }[] } =>
  JSON.parse(readFileSync(join(import.meta.dir, `../../../contract/fixtures/v1/${name}.json`), 'utf8'))

const results = (name: string, step: number): BoardOpResult[] => fixture(name).steps[step]!.expect.subset.results

/** A task the Cloud already has: a recorded revision per field, so a local edit can be a patch with a base. */
function synced(s: ReturnType<typeof state>, id: string, title: string): void {
  s.book.tasks.push({ id, title, status: 'todo', createdAt: T0, updatedAt: T0 })
  s.side.fields[keyOf('task', id)] = { title: 1, statusGroup: 1 }
  s.side.created[keyOf('task', id)] = { rev: 1, ours: true }
}

describe('board-state.json', () => {
  const step = fixture('board-state').steps[0]!.expect.subset

  test('the owner of a personal workspace (read + write + manage, adoption merge): the loop syncs and then pulls from cursor 0', async () => {
    const queries: unknown[] = []
    const transport: BoardTransport = {
      async getBoard() { return { status: 200, body: { workspaceId: 'ws_p', rev: 0, people: [], ...step } } },
      async getChanges(q) { queries.push(q); return { status: 200, body: { cursor: 0, more: false, entities: [] } } },
      async postOps() { return { status: 200, body: { rev: 0, clockSkewMs: 0, results: [] } } },
    }
    const states: string[] = []
    const loop = createBoardSyncLoop({
      book: { async transactBook(fn) { return fn(emptyBook()) } },
      side: { async update(init, fn) { return fn(init()) } },
      context: () => context(),
      transport,
      clock: { now: () => 0, after: () => () => {} },
      onEvent: e => { if (e.type === 'state') states.push(e.state) },
    })
    await loop.cycle()
    expect(loop.state()).toBe('idle')
    expect(queries[0]).toMatchObject({ cursor: 0 })
    expect(states).not.toContain('read_only')
  })

  test('the same board without board.write is read-only', async () => {
    const loop = createBoardSyncLoop({
      book: { async transactBook(fn) { return fn(emptyBook()) } },
      side: { async update(init, fn) { return fn(init()) } },
      context: () => context(),
      transport: {
        async getBoard() { return { status: 200, body: { workspaceId: 'ws_p', rev: 0, people: [], ...step, permissions: ['board.read'] } } },
        async getChanges() { return { status: 200, body: { cursor: 0, more: false, entities: [] } } },
        async postOps() { return { status: 200, body: { rev: 0, clockSkewMs: 0, results: [] } } },
      },
      clock: { now: () => 0, after: () => () => {} },
    })
    await loop.cycle()
    expect(loop.state()).toBe('read_only')
  })
})

describe('board-changes-gone.json', () => {
  test('a patch that meets the tombstone (gone deleted) goes to the local trash, and a second delete (duplicate) is a quiet success', () => {
    const ctx = context()
    const s = state()
    synced(s, 't-90e0000001', 'Short lived')
    editEntity(ctx, s, 'task', 't-90e0000001', t => { t.title = 'late edit' }, { person: true }, T0)
    const req = nextRequest(ctx, s, T0)
    if (req.kind !== 'send') throw new Error('expected a request')
    expect(req.request.ops.map(o => [o.op, o.kind, o.id])).toEqual([['patch', 'task', 't-90e0000001']])
    onResults(ctx, s, { rev: 5, clockSkewMs: 0, results: results('board-changes-gone', 2) }, T0)
    expect(s.book.tasks).toEqual([])
    expect(s.side.trash.some(t => t.entity.id === 't-90e0000001')).toBe(true)
    expect(s.side.notSent).toEqual([])

    // delete → applied, then the same delete again → duplicate: nothing is listed, nothing is undone
    const t = state()
    synced(t, 't-90e0000001', 'Short lived')
    queueDelete(ctx, t, 'task', 't-90e0000001', { person: true }, T0)
    nextRequest(ctx, t, T0)
    onResults(ctx, t, { rev: 6, clockSkewMs: 0, results: results('board-changes-gone', 1) }, T0)
    queueDelete(ctx, t, 'task', 't-90e0000001', { person: true }, T0)
    nextRequest(ctx, t, T0)
    onResults(ctx, t, { rev: 6, clockSkewMs: 0, results: results('board-changes-gone', 3) }, T0)
    expect(t.side.notSent).toEqual([])
    expect(t.side.outbox).toEqual([])
    expect(t.side.inflight).toBeUndefined()
  })

  test('a cursor the Cloud does not know (400 invalid_cursor) makes the client take a full snapshot, not retry the cursor', async () => {
    const answer = fixture('board-changes-gone').steps[5]!
    expect(answer.expect.status).toBe(400)
    const queries: { cursor: number; full?: 1 }[] = []
    let first = true
    let side: ReturnType<typeof state>['side'] | null = null
    const ctx = context()
    const loop = createBoardSyncLoop({
      book: { async transactBook(fn) { return fn(emptyBook()) } },
      side: { async update(init, fn) { side ??= init(); side.cursor = side.cursor || 999_999_999; return fn(side) } },
      context: () => ctx,
      transport: {
        async getBoard() { return { status: 200, body: { workspaceId: 'ws_1', personal: false, rev: 3, adoption: 'merge', permissions: ['board.read', 'board.write'], people: [] } } },
        async getChanges(q) {
          queries.push(q)
          if (first) { first = false; return { status: answer.expect.status, body: answer.expect.subset } }
          return { status: 200, body: { cursor: 3, more: false, entities: [] } }
        },
        async postOps() { return { status: 200, body: { rev: 0, clockSkewMs: 0, results: [] } } },
      },
      clock: { now: () => 0, after: () => () => {} },
    })
    await loop.cycle()
    expect(queries[0]).toMatchObject({ cursor: 999_999_999 })
    expect(queries[1]).toMatchObject({ cursor: 0, full: 1 })
  })
})

describe('board-ops-conflict.json', () => {
  test('merged and stale name the fields this machine lost; the loss is reported, nothing is listed as not sent', () => {
    const ctx = context()
    for (const [step, status] of [[2, 'merged'], [3, 'stale']] as const) {
      const s = state()
      synced(s, 't-c0f11c7001', 'minha versão')
      editEntity(ctx, s, 'task', 't-c0f11c7001', t => { t.title = 'minha outra versão' }, { person: true }, T0)
      nextRequest(ctx, s, T0)
      const answer = results('board-ops-conflict', step)
      expect(answer[0]!.status).toBe(status)
      const report = onResults(ctx, s, { rev: 8, clockSkewMs: 0, results: answer }, T0)
      expect(report.lost).toEqual([{ kind: 'task', id: 't-c0f11c7001', fields: ['title'] }])
      expect(s.side.notSent).toEqual([])
      expect(s.side.outbox).toEqual([])
    }
  })
})

describe('board-ops-refused.json', () => {
  test('refusals are per operation: each one is handled as §5.3 says and the applied one is not touched', () => {
    const ctx = context()
    const s = state()
    // the local entities behind the batch: three creates, one create the Cloud will call invalid, a patch on a task the Cloud forgot
    for (const id of ['t-4ef05ed001', 't-4ef05ed002', 't-4ef05ed003', 't-4ef05ed004']) {
      s.book.tasks.push({ id, title: `tarefa ${id.slice(-3)}`, status: 'todo', createdAt: T0, updatedAt: T0 })
      queueCreate(ctx, s, 'task', id, { person: true }, T0)
    }
    synced(s, 't-4ef05ed005', 'esquecida')
    editEntity(ctx, s, 'task', 't-4ef05ed005', t => { t.title = 'editada' }, { person: true }, T0)
    s.book.statuses.push({ id: 'done', label: 'Done', color: '#000000', protected: true, order: 4 })
    queueDelete(ctx, s, 'status', 'done', { person: true }, T0)

    const req = nextRequest(ctx, s, T0)
    if (req.kind !== 'send') throw new Error('expected a request')
    const sent = req.request.ops.map(o => o.id)
    // the fixture's own indexes count two ops this client cannot even build (a bad id, a forbidden `cwd` field): re-index by id
    const answers = results('board-ops-refused', 0).filter(r => sent.includes(r.id)).map(r => ({ ...r, index: sent.indexOf(r.id) }))
    expect(answers.map(r => r.id).sort()).toEqual([...sent].sort())

    const report = onResults(ctx, s, { rev: 20, clockSkewMs: 0, results: answers }, T0)
    expect(report.claimLost).toEqual([])
    // refused create (any reason): the local entity stays, listed with its reason and field
    for (const id of ['t-4ef05ed002', 't-4ef05ed003', 't-4ef05ed004']) expect(s.book.tasks.some(t => t.id === id)).toBe(true)
    const listed = Object.fromEntries(s.side.notSent.map(n => [n.id, n]))
    expect(listed['t-4ef05ed002']).toMatchObject({ reason: 'content_refused' })
    expect(listed['t-4ef05ed003']).toMatchObject({ reason: 'content_refused', field: 'fields.title' })
    expect(listed['t-4ef05ed004']).toMatchObject({ reason: 'invalid_field' })
    // the applied create is not listed
    expect(listed['t-4ef05ed001']).toBeUndefined()
    // gone unknown on a patch: the local copy goes to the local trash, never deleted outright
    expect(s.book.tasks.some(t => t.id === 't-4ef05ed005')).toBe(false)
    expect(s.side.trash.some(t => t.entity.id === 't-4ef05ed005')).toBe(true)
    // refused delete (protected): undone locally, listed, and a full snapshot is asked for
    expect(s.book.statuses.some(x => x.id === 'done')).toBe(true)
    expect(listed['done']).toMatchObject({ reason: 'protected' })
    expect(report.needsFullPull).toBe(true)
    expect(s.side.outbox).toEqual([])
    expect(s.side.inflight).toBeUndefined()
  })

  test('an envelope refusal (400 invalid_body) is not a per-op result: the batch is dropped to "not sent" with the Cloud\'s code', async () => {
    const answer = fixture('board-ops-refused').steps[1]!
    expect(answer.expect.status).toBe(400)
    const ctx = context()
    const book = emptyBook()
    book.tasks.push({ id: 't-4ef05ed001', title: 'x', status: 'todo', createdAt: T0, updatedAt: T0 })
    let side: ReturnType<typeof state>['side'] | null = null
    const posts: unknown[] = []
    const loop = createBoardSyncLoop({
      book: { async transactBook(fn) { return fn(book) } },
      side: { async update(init, fn) { side ??= init(); return fn(side) } },
      context: () => ctx,
      capture: true,
      transport: {
        async getBoard() { return { status: 200, body: { workspaceId: 'ws_1', personal: false, rev: 0, adoption: 'merge', permissions: ['board.read', 'board.write'], people: [] } } },
        async getChanges() { return { status: 200, body: { cursor: 0, more: false, entities: [] } } },
        async postOps(r) { posts.push(r); return { status: answer.expect.status, body: answer.expect.subset } },
      },
      clock: { now: () => Date.parse(T0), after: () => () => {} },
    })
    await loop.cycle()
    expect(posts).toHaveLength(1)
    expect(side!.notSent.map(n => n.reason)).toEqual(['invalid_body'])
    expect(side!.outbox).toEqual([])
    expect(book.tasks).toHaveLength(1)
  })
})
