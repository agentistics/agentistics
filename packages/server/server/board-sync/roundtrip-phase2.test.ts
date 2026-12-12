/** The four `phase2` cases of `board-roundtrip.json`: clamped time, results, late delete, 410 + full snapshot (M4–M6). */
import { describe, expect, test } from 'bun:test'
import { applyPage } from './pull'
import { onCursorExpired, pullQuery, startPull } from './pull'
import { discard, editEntity, nextRequest, onResults, queueCreate, queueDelete } from './outbox'
import type { BoardOp } from './wire'
import { caseNamed, context, seedSubtask, seedTask, state, T0, TASK } from './world.testing'

const ops = (s: ReturnType<typeof state>): BoardOp[] => s.side.outbox.map(p => p.op)

describe('roundtrip.json · phase 2 (outbox, results, pull loop)', () => {
  test('clamped time: the client sends the edit time and reads its clock at every attempt (§4.1)', () => {
    const c = caseNamed('clamped time')
    for (const row of c.table) {
      const ctx = context()
      const s = state()
      seedTask(s)
      editEntity(ctx, s, 'task', TASK, t => { t.priority = 'urgent' }, { person: true }, row.at)
      const first = nextRequest(ctx, s, row.clientTime)
      const again = nextRequest(ctx, s, row.serverNow)
      if (first.kind !== 'send' || again.kind !== 'send') throw new Error('expected a request')
      expect(first.request.ops[0]!.at).toBe(row.at)
      expect(first.request.clientTime).toBe(row.clientTime)
      expect(again.request.clientTime).toBe(row.serverNow)
      expect(again.request.batchId).toBe(first.request.batchId)
      expect(JSON.stringify(again.request.ops)).toBe(JSON.stringify(first.request.ops))
    }
  })

  test('results: every row handled (§5.3)', () => {
    const c = caseNamed('results the client must handle')
    const ctx = context()
    const s = state()
    seedTask(s, { detail: 'meu texto' })
    s.book.tasks.push({ id: 't-dead000001', title: 'Morta', status: 'todo', createdAt: T0, updatedAt: T0 })
    s.book.comments.push({ id: 'c-big0000001', taskId: TASK, author: 'Ana', body: 'grande', createdAt: T0 })
    s.book.statuses.push({ id: 'qa', label: 'QA', color: '#a855f7', protected: false, order: 3 })
    s.book.statuses.push({ id: 'done', label: 'Done', color: '#000000', protected: true, order: 4 })
    seedSubtask(s, {}, 's-n0tsent01')
    editEntity(ctx, s, 'task', TASK, t => { t.detail = 'novo' }, { person: true }, T0)
    editEntity(ctx, s, 'task', 't-dead000001', t => { t.title = 'edit' }, { person: true }, T0)
    queueCreate(ctx, s, 'comment', 'c-big0000001', { person: true }, T0)
    queueCreate(ctx, s, 'status', 'qa', { person: true }, T0)
    queueDelete(ctx, s, 'status', 'done', { person: true }, T0)
    queueCreate(ctx, s, 'subtask', 's-n0tsent01', { person: true }, T0)
    const req = nextRequest(ctx, s, T0)
    if (req.kind !== 'send') throw new Error('expected a request')
    const results = c.results.map((r: any) => ({ ...r, index: req.request.ops.findIndex(o => o.id === r.id) }))
    const report = onResults(ctx, s, { rev: 100, results, clockSkewMs: 0 }, T0)
    expect(s.side.outbox).toEqual([])
    expect(s.side.inflight).toBeUndefined()
    expect(report.lost).toEqual([{ kind: 'task', id: TASK, fields: ['detail'] }])
    // gone deleted on a patch: local trash, never an outright delete
    expect(s.book.tasks.some(t => t.id === 't-dead000001')).toBe(false)
    expect(s.side.trash.some(t => t.entity.id === 't-dead000001')).toBe(true)
    expect(s.book.comments).toHaveLength(1) // too_large on a create keeps the value and lists it
    expect(s.book.statuses.some(x => x.id === 'done')).toBe(true) // a refused delete is undone
    expect(s.book.subtasks.some(x => x.id === 's-n0tsent01')).toBe(true) // a refused create is kept, listed, never reverted
    expect(s.side.notSent.find(n => n.id === 'c-big0000001')!.field).toBe('fields.body')
    expect(s.side.notSent.map(n => [n.id, n.reason])).toEqual([
      ['c-big0000001', 'too_large'], ['done', 'protected'], ['s-n0tsent01', 'forbidden'],
    ].sort((a, b) => req.request.ops.findIndex(o => o.id === a[0]) - req.request.ops.findIndex(o => o.id === b[0])) as never)
    expect(report.needsFullPull).toBe(true)
  })

  test('late delete refused, undone locally (S5, N7)', () => {
    const c = caseNamed('late delete refused')
    const ctx = context()
    const s = state()
    seedTask(s)
    seedSubtask(s)
    s.book.files.push({ id: 'f-aa11bb22cc', taskId: TASK, name: 'a', size: 1, createdAt: T0 } as never)
    s.side.cursor = 30
    queueDelete(ctx, s, 'task', TASK, { person: true }, '2026-12-06T10:00:00.000Z')
    expect(ops(s)).toEqual(c.wire.ops)
    expect(s.book.tasks).toEqual([])
    nextRequest(ctx, s, T0)
    const report = onResults(ctx, s, { rev: 40, results: c.wire.results, clockSkewMs: 0 }, T0)
    expect(s.book.tasks).toHaveLength(1)
    expect(s.book.subtasks).toHaveLength(1)
    expect(s.book.files).toHaveLength(1)
    expect(s.book.tombstones).toEqual([])
    expect(report.eraseBytes).toEqual([])
    expect(report.needsFullPull).toBe(true)
    expect(s.side.notSent[0]).toMatchObject({ op: 'delete', reason: 'changed_since' })
    expect(discard(s, s.side.notSent[0]!, T0)).toEqual({ needsFullPull: true }) // discard takes the server value with the next full snapshot
  })

  test('410 and the full snapshot (N3)', () => {
    const c = caseNamed('410 and the full snapshot')
    const ctx = context()
    const s = state()
    s.side.cursor = 120
    const round = startPull(s)
    expect(pullQuery(round)).toEqual({ cursor: 120 })
    expect(onCursorExpired(s, round, 200)).toBe('snapshot')
    expect(pullQuery(round)).toEqual({ cursor: 0, full: 1 })
    applyPage(ctx, s, round, { cursor: 180, more: true, entities: [] }, T0)
    expect(s.side.cursor).toBe(120) // not moved over a half board
    expect(pullQuery(round)).toEqual({ cursor: 180, full: 1 })
    applyPage(ctx, s, round, { cursor: 260, more: false, entities: [] }, T0)
    expect(s.side.cursor).toBe(260)
    expect(pullQuery(round)).toEqual({ cursor: 260 })
    expect(c.table).toHaveLength(4)
  })
})
