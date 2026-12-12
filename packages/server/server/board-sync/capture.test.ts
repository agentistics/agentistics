/** U8 phase 3b · M8: local capture by diff against the shadow — every local door reaches the outbox, the sync's own writes never echo. */
import { describe, expect, test } from 'bun:test'
import { captureLocal, refreshShadow, snapshotBook } from './capture'
import { keyOf } from './local'
import { pendingOps } from './outbox'
import { context, entityOf, opOf, pull, seedSubtask, seedTask, state, SUB, T0, TASK } from './world.testing'

const AT = '2026-12-09T10:00:00.000Z'

/** A book that the board already has: revisions recorded, shadow taken. */
function synced() {
  const ctx = context()
  const s = state()
  seedTask(s)
  seedSubtask(s)
  for (const [kind, id] of [['task', TASK], ['subtask', SUB]] as const) {
    s.side.fields[keyOf(kind, id)] = { title: 2, status: 2, statusGroup: 2 }
    s.side.created[keyOf(kind, id)] = { rev: 1, ours: true }
  }
  refreshShadow(ctx, s)
  return { ctx, s }
}

describe('M8 · local capture', () => {
  test('a known entity absent from the shadow is never created again', () => {
    const { ctx, s } = synced()
    s.side.shadow = {}
    expect(captureLocal(ctx, s, AT).created).toBe(0)
    expect(pendingOps(s)).toHaveLength(0)
  })

  test('a vanished entity the Cloud never knew is never deleted on the wire', () => {
    const { ctx, s } = synced()
    delete s.side.fields[`task:${TASK}`]
    s.book.tasks = []
    expect(captureLocal(ctx, s, AT).deleted).toBe(0)
    expect(pendingOps(s)).toHaveLength(0)
  })
  test('nothing changed: nothing queued', () => {
    const { ctx, s } = synced()
    expect(captureLocal(ctx, s, AT)).toEqual({ created: 0, edited: 0, deleted: 0, held: 0 })
    expect(pendingOps(s)).toHaveLength(0)
  })

  test('an edit by another door (a plain book write) becomes one patch with the base captured', () => {
    const { ctx, s } = synced()
    s.book.tasks[0]!.title = 'Novo título'
    s.book.tasks[0]!.updatedAt = AT
    expect(captureLocal(ctx, s, AT).edited).toBe(1)
    const ops = pendingOps(s).map(p => p.op)
    expect(ops).toHaveLength(1)
    expect(ops[0]).toMatchObject({ op: 'patch', kind: 'task', fields: { title: 'Novo título' }, base: { title: 2 } })
    // the shadow moved: a second capture finds nothing more
    expect(captureLocal(ctx, s, AT).edited).toBe(0)
  })

  test('a new entity becomes a create; an edit on top of it before the send stays ONE create', () => {
    const { ctx, s } = synced()
    s.book.subtasks.push({ id: 's-0000000002', taskId: TASK, title: 'Outra peça', status: 'todo', done: false, createdAt: AT, updatedAt: AT })
    expect(captureLocal(ctx, s, AT).created).toBe(1)
    s.book.subtasks[1]!.title = 'Outra peça, renomeada'
    expect(captureLocal(ctx, s, AT).edited).toBe(1)
    const creates = pendingOps(s).map(p => p.op).filter(o => o.kind === 'subtask')
    expect(creates).toHaveLength(1)
    expect(creates[0]).toMatchObject({ op: 'create', fields: { title: 'Outra peça, renomeada' } })
  })

  test('a vanished task is one delete (its children leave with it); an unsent create is withdrawn instead', () => {
    const { ctx, s } = synced()
    s.book.tasks = []
    s.book.subtasks = []
    expect(captureLocal(ctx, s, AT).deleted).toBe(1)
    expect(pendingOps(s).map(p => `${p.op.op}:${p.op.kind}`)).toEqual(['delete:task'])

    const t = synced()
    t.s.book.subtasks.push({ id: 's-0000000003', taskId: TASK, title: 'Efêmera', status: 'todo', done: false, createdAt: AT, updatedAt: AT })
    captureLocal(t.ctx, t.s, AT)
    t.s.book.subtasks.pop()
    captureLocal(t.ctx, t.s, AT)
    expect(pendingOps(t.s)).toHaveLength(0)
  })

  test('what a pull wrote never echoes back when the sync folds it into the shadow', () => {
    const { ctx, s } = synced()
    const op = opOf(ctx, s, 'task', TASK, { person: true }, T0)
    pull(ctx, s, entityOf({ ...op, fields: { ...op.fields, title: 'Mudou na nuvem' } }, 9))
    refreshShadow(ctx, s)
    expect(captureLocal(ctx, s, AT)).toEqual({ created: 0, edited: 0, deleted: 0, held: 0 })
    expect(pendingOps(s)).toHaveLength(0)
  })

  test('a removal that looks like a lost book is HELD, not sent', () => {
    const { ctx, s } = synced()
    for (let i = 0; i < 25; i++) {
      const id = `s-${String(i + 10).padStart(10, '0')}`
      s.book.subtasks.push({ id, taskId: TASK, title: `p${i}`, status: 'todo', done: false, createdAt: T0, updatedAt: T0 })
      s.side.fields[keyOf('subtask', id)] = { title: 1 }
    }
    refreshShadow(ctx, s)
    s.book.tasks = []
    s.book.subtasks = []
    const r = captureLocal(ctx, s, AT)
    expect(r.held).toBeGreaterThan(20)
    expect(r.deleted).toBe(0)
    expect(pendingOps(s)).toHaveLength(0)
  })

  test('the shadow is the projection, so a held pedido title is never in it nor in a captured patch', () => {
    const { ctx, s } = synced()
    Object.assign(s.book.tasks[0]!, { title: 'segredo do pedido', textHeld: ['title', 'detail'], textFrom: 'ownerRequest' })
    s.book.tasks[0]!.updatedAt = AT
    captureLocal(ctx, s, AT)
    expect(JSON.stringify([snapshotBook(ctx, s), pendingOps(s)])).not.toContain('segredo do pedido')
  })
})
