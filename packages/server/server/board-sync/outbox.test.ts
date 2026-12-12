/** §5.1/§5.3/§5.4 outbox, results and pull. */
import { describe, expect, test } from 'bun:test'
import {
  applyPage, autoAdvance, editEntity, nextRequest, onCursorExpired, onPostFailure, onResults, ordered, queueClaim, queueCreate,
  queueDelete, queueRestore, onBoardState, queueRelease, rebuildStaleBatch, renumberCriteria, resend, startPull, LIMITS,
  type BoardOp, type BoardOpResult, type Entity,
} from './index'
import { bruno, context, entityOf, pull, SUB, TASK, T0, seedSubtask, seedTask, state } from './world.testing'

const day = (d: number, h = '10:00') => `2026-12-0${d}T${h}:00.000Z`
const ops = (s: ReturnType<typeof state>): BoardOp[] => s.side.outbox.map((p) => p.op)
const send = (ctx: ReturnType<typeof context>, s: ReturnType<typeof state>, now = T0) => {
  const r = nextRequest(ctx, s, now)
  if (r.kind !== 'send') throw new Error(`expected a request, got ${r.kind}`)
  return r.request
}
const answer = (ctx: ReturnType<typeof context>, s: ReturnType<typeof state>, results: Omit<BoardOpResult, 'index' | 'id'>[]) => {
  const flying = s.side.inflight!.ops
  return onResults(ctx, s, { rev: 999, clockSkewMs: 0, results: results.map((r, i) => ({ ...r, index: i, id: flying[i]!.op.id })) }, T0)
}
const edit = (ctx: ReturnType<typeof context>, s: ReturnType<typeof state>, f: (t: any) => void, at = T0, kind: 'task' | 'subtask' = 'task', id = TASK) =>
  editEntity(ctx, s, kind, id, f, { person: true }, at)

describe('offline days', () => {
  test('edits keep their own time; the batch is resent byte for byte, then rebuilt after 30 days', () => {
    const ctx = context()
    const s = state()
    seedTask(s, { labels: ['a'] })
    s.side.fields[`task:${TASK}`] = { title: 4, priority: 5, labels: 6 }
    s.side.sets[`task:${TASK}`] = { labels: { a: 6 } }
    edit(ctx, s, (t) => { t.title = 'dia 1' }, day(1))
    edit(ctx, s, (t) => { t.priority = 'high' }, day(3))
    edit(ctx, s, (t) => { t.labels = ['a', 'b'] }, day(4))
    expect(ops(s).map((o) => o.at)).toEqual([day(1), day(3), day(4)]) // three-day-old title does not ride on today
    expect(ops(s)[0]!.base).toEqual({ title: 4 })
    const first = send(ctx, s, day(4))
    expect(send(ctx, s, day(8)).ops).toEqual(first.ops)
    expect(send(ctx, s, day(8)).batchId).toBe(first.batchId)
    expect(nextRequest(ctx, s, '2027-01-04T10:00:00.000Z').kind).toBe('rebuild')
    const gone: Entity = {
      kind: 'task', id: TASK, rev: 20, createdRev: 1, createdBy: { userId: 'u', actor: { kind: 'person' } },
      fields: { labels: { v: ['a'], rev: 9, at: day(6), by: { userId: 'u', actor: { kind: 'person' } }, items: { a: 6 } } },
    }
    rebuildStaleBatch(s, [gone])
    const rebuilt = send(ctx, s, '2027-01-04T10:00:00.000Z')
    expect(rebuilt.batchId).not.toBe(first.batchId)
    expect(rebuilt.ops[2]!.sets).toEqual({ labels: { add: [] } })
  })
})

describe('coalescing (§5.1.2)', () => {
  test('create + patch → one create; null clears the field', () => {
    const ctx = context()
    const s = state()
    seedTask(s, { dueDate: '2026-12-20', labels: ['a'] })
    queueCreate(ctx, s, 'task', TASK, { person: true }, day(1))
    edit(ctx, s, (t) => { delete t.dueDate; t.labels = ['b']; t.title = 'x' }, day(2))
    expect(ops(s)).toHaveLength(1)
    expect(ops(s)[0]).toMatchObject({ op: 'create', at: day(1), fields: { title: 'x', labels: ['b'] } })
    expect(ops(s)[0]!.fields).not.toHaveProperty('dueDate')
  })

  test('patch + patch merge only for the same field set: earliest base, latest value and at', () => {
    const ctx = context()
    const s = state()
    seedTask(s)
    s.side.fields[`task:${TASK}`] = { title: 4 }
    edit(ctx, s, (t) => { t.title = 'a' }, day(1))
    s.side.fields[`task:${TASK}`] = { title: 9 }
    edit(ctx, s, (t) => { t.title = 'b' }, day(2))
    expect(ops(s)).toEqual([expect.objectContaining({ at: day(2), fields: { title: 'b' }, base: { title: 4 } })])
    // different field: separate; overlapping but different set: separate
    edit(ctx, s, (t) => { t.priority = 'low' }, day(3))
    edit(ctx, s, (t) => { t.priority = 'high'; t.title = 'c' }, day(4))
    expect(ops(s)).toHaveLength(3)
    // and never across an overlapping op in between (it would reorder the values)
    edit(ctx, s, (t) => { t.title = 'd' }, day(5))
    expect(ops(s)).toHaveLength(4)
  })

  test('a different actor is not merged; a set delta composes and an unsent add is withdrawn', () => {
    const ctx = context()
    const s = state()
    seedTask(s, { labels: ['x'] })
    s.side.sets[`task:${TASK}`] = { labels: { x: 3 } }
    edit(ctx, s, (t) => { t.labels = ['x', 'y'] }, day(1))
    edit(ctx, s, (t) => { t.labels = [] }, day(2))
    expect(ops(s)).toHaveLength(1)
    expect(ops(s)[0]!.sets).toEqual({ labels: { remove: [{ item: 'x', rev: 3 }] } })
    edit(ctx, s, (t) => { t.title = 'p' }, day(3))
    editEntity(ctx, s, 'task', TASK, (t) => { t.title = 'q' }, { session: '1567e9ed1d' }, day(4))
    expect(ops(s)).toHaveLength(3)
  })

  test('an op already in flight is frozen', () => {
    const ctx = context()
    const s = state()
    seedTask(s)
    edit(ctx, s, (t) => { t.title = 'a' }, day(1))
    send(ctx, s)
    edit(ctx, s, (t) => { t.title = 'b' }, day(2))
    expect(s.side.inflight!.ops[0]!.op.fields).toEqual({ title: 'a' })
    expect(ops(s)).toHaveLength(1)
  })
})

describe('ordering and batching (§4)', () => {
  test('vocabulary → task → group → subtask → thread → comment → rest → event; deletes last, children first', () => {
    const ctx = context()
    const s = state()
    seedTask(s)
    seedSubtask(s)
    seedSubtask(s, { isGroup: true }, 'g-aaaaaaaaaa')
    s.book.statuses.push({ id: 'qa', label: 'QA', color: '#000000', protected: false, order: 1 })
    s.book.comments.push({ id: 'c-11111111', taskId: TASK, author: 'x', body: 'b', createdAt: T0 })
    s.book.threads.push({ id: 'th-11111111', taskId: TASK, title: 't', kind: 'topic', openedBy: 'x', createdAt: T0, participants: [] })
    s.book.events.push({ id: 'e-11111111', taskId: TASK, at: T0, actor: 'x', kind: 'k' })
    s.book.files.push({ id: 'f-11111111', taskId: TASK, name: 'n', size: 1, createdAt: T0 })
    for (const [kind, id] of [['event', 'e-11111111'], ['file', 'f-11111111'], ['comment', 'c-11111111'], ['thread', 'th-11111111'], ['subtask', SUB], ['subtask', 'g-aaaaaaaaaa'], ['task', TASK], ['status', 'qa']] as const) {
      queueCreate(ctx, s, kind, id, { person: true }, T0)
    }
    expect(ordered(s, s.side.outbox).map((p) => p.op.kind + (p.op.id.startsWith('g-') ? ':g' : ''))).toEqual(
      ['status', 'task', 'subtask:g', 'subtask', 'thread', 'comment', 'file', 'event'])
    s.side.outbox = []
    queueDelete(ctx, s, 'status', 'qa', { person: true }, T0)
    queueDelete(ctx, s, 'subtask', 'g-aaaaaaaaaa', { person: true }, T0)
    queueDelete(ctx, s, 'comment', 'c-11111111', { person: true }, T0)
    queueDelete(ctx, s, 'subtask', SUB, { person: true }, T0)
    editEntity(ctx, s, 'task', TASK, (t) => { t.status = 'qa' }, { person: true }, T0)
    expect(ordered(s, s.side.outbox).map((p) => `${p.op.op}:${p.op.id}`)).toEqual([
      `patch:${TASK}`, 'delete:c-11111111', `delete:${SUB}`, 'delete:g-aaaaaaaaaa', 'delete:qa'])
  })

  test('splits by count and bytes; an op over maxOpBytes goes to not sent; 413 refreezes smaller', () => {
    const ctx = context()
    const s = state()
    seedTask(s)
    for (let i = 0; i < 5; i++) {
      seedSubtask(s, { notes: i === 4 ? 'x'.repeat(200_000) : 'x'.repeat(400) }, `s-aaaaaaaa${i}0`)
      queueCreate(ctx, s, 'subtask', `s-aaaaaaaa${i}0`, { person: true }, T0)
    }
    const limits = { maxOps: 3, maxBodyBytes: 1500, maxOpBytes: LIMITS.maxOpBytes }
    const a = nextRequest(ctx, s, T0, limits)
    if (a.kind !== 'send') throw new Error('send')
    expect(a.request.ops.length).toBeLessThanOrEqual(2)
    expect(onPostFailure(s, { status: 413, maxOps: 1 }, limits, T0)).toBe('split')
    const b = nextRequest(ctx, s, T0, limits)
    if (b.kind !== 'send') throw new Error('send')
    expect(b.request.ops).toHaveLength(1)
    expect(b.request.batchId).not.toBe(a.request.batchId)
    expect(s.side.notSent).toEqual([expect.objectContaining({ reason: 'too_large', id: 's-aaaaaaaa40' })])
  })

  test('board_denied drains to not sent and detaches; read_only too; paused and 5xx keep the batch', () => {
    const ctx = context()
    for (const [failure, reason] of [[{ status: 403, error: 'board_denied' }, 'board_denied'], [{ status: 403, error: 'board_read_only' }, 'read_only']] as const) {
      const s = state()
      seedTask(s)
      edit(ctx, s, (t) => { t.title = 'a' })
      send(ctx, s)
      edit(ctx, s, (t) => { t.priority = 'low' })
      onPostFailure(s, failure, { ...LIMITS }, T0)
      expect(s.side.notSent.map((n) => n.reason)).toEqual([reason, reason])
      expect(nextRequest(ctx, s, T0).kind).toBe('idle')
      // access back: the person can re-send
      s.side.detached = s.side.readOnly = false
      resend(ctx, s, s.side.notSent[0]!, day(9, '11:00'))
      expect(send(ctx, s).ops).toHaveLength(1)
    }
    const s = state()
    seedTask(s)
    edit(ctx, s, (t) => { t.title = 'a' })
    const first = send(ctx, s)
    expect(onPostFailure(s, { status: 403, error: 'flow_disabled' }, { ...LIMITS }, T0)).toBe('paused')
    expect(onPostFailure(s, { status: 503 }, { ...LIMITS }, T0)).toBe('retry')
    expect(send(ctx, s).batchId).toBe(first.batchId)
  })
})

describe('board state (§3.1)', () => {
  test('without board.write what waits goes to not sent; with it back the machine re-attaches', () => {
    const ctx = context()
    const s = state()
    seedTask(s)
    edit(ctx, s, (t) => { t.title = 'a' })
    s.side.detached = true
    onBoardState(s, ['board.read'], T0)
    expect(s.side).toMatchObject({ detached: false, readOnly: true, outbox: [] })
    expect(s.side.notSent[0]).toMatchObject({ reason: 'read_only' })
    onBoardState(s, ['board.read', 'board.write'], T0)
    expect(s.side.readOnly).toBe(false)
  })
})

describe('held text never leaks through an event (§2.2 rule 2)', () => {
  test('also when the marked subtask is already in the trash, and the original request text', () => {
    const ctx = context()
    const s = state()
    seedTask(s)
    seedSubtask(s, { title: 'segredo do pedido', textFrom: 'ownerRequest', textHeld: ['title', 'notes'], ownerRequest: { text: 'faça o relatório do cliente X' } })
    s.book.events.push({ id: 'e-11111111', taskId: TASK, at: T0, actor: 'x', kind: 'rename', from: 'faça o relatório do cliente X', detail: 'removed "segredo do pedido"' })
    queueDelete(ctx, s, 'subtask', SUB, { person: true }, T0)
    queueCreate(ctx, s, 'event', 'e-11111111', { person: true }, T0)
    const sent = JSON.stringify(ops(s))
    expect(sent).not.toContain('segredo')
    expect(sent).not.toContain('cliente X')
    expect(sent).toContain(`removed \\\"subtask:${SUB}\\\"`)
  })
})

describe('results (§5.3)', () => {
  test('applied raises the base of pending ops on the same field; the pending value is not overwritten', () => {
    const ctx = context()
    const s = state()
    seedTask(s)
    queueCreate(ctx, s, 'task', TASK, { person: true }, day(1))
    const created = send(ctx, s).ops[0]!
    edit(ctx, s, (t) => { t.title = 'depois' }, day(2))
    expect(ops(s)[0]!.base).toEqual({ title: 0 })
    answer(ctx, s, [{ status: 'applied', entity: entityOf(created, 7) }])
    expect(ops(s)[0]!.base).toEqual({ title: 7 })
    expect(s.book.tasks[0]!.title).toBe('depois')
  })

  test('a refused patch reverts to the server value; content_refused keeps the local one; claim_held reverts the claim', () => {
    const ctx = context()
    for (const [reason, expected] of [['forbidden', 'server'], ['content_refused', 'local'], ['who_knows', 'server']] as const) {
      const s = state()
      seedTask(s, { title: 'server' })
      edit(ctx, s, (t) => { t.title = 'local' })
      send(ctx, s)
      const server = entityOf({ op: 'create', kind: 'task', id: TASK, at: T0, actor: { kind: 'person' }, fields: { title: 'server' } }, 3)
      answer(ctx, s, [{ status: 'refused', reason, entity: server }])
      expect(s.book.tasks[0]!.title).toBe(expected)
      expect(s.side.notSent).toHaveLength(1)
    }
    const s = state()
    seedTask(s, { claim: { by: '1567e9ed1d', at: day(1), expiresAt: day(2), sessionId: '1567e9ed1d' } })
    queueClaim(ctx, s, TASK, { session: '1567e9ed1d' }, day(1))
    queueRelease(ctx, s, TASK, { session: '1567e9ed1d' }, day(1))
    s.side.outbox.pop()
    send(ctx, s)
    const report = answer(ctx, s, [{ status: 'refused', reason: 'claim_held' }])
    expect(s.book.tasks[0]!.claim).toBeUndefined()
    expect(report.claimLost).toEqual([{ taskId: TASK, sessionRef: '1567e9ed1d' }])
  })

  test('refused create: kept, listed; a later edit sends a new create, never a patch', () => {
    const ctx = context()
    const s = state()
    seedTask(s)
    queueCreate(ctx, s, 'task', TASK, { person: true }, T0)
    send(ctx, s)
    answer(ctx, s, [{ status: 'refused', reason: 'limit_reached' }])
    expect(s.book.tasks).toHaveLength(1)
    edit(ctx, s, (t) => { t.title = 'de novo' })
    expect(ops(s)).toEqual([expect.objectContaining({ op: 'create', fields: expect.objectContaining({ title: 'de novo' }) })])
    expect(s.side.notSent).toEqual([])
  })

  test('gone deleted on create: another person → re-mint and rewrite; same person → trash', () => {
    const ctx = context()
    for (const owner of ['usr_bru', 'usr_ana']) {
      const s = state()
      seedTask(s)
      seedSubtask(s)
      queueCreate(ctx, s, 'task', TASK, { person: true }, T0)
      queueCreate(ctx, s, 'subtask', SUB, { person: true }, T0)
      send(ctx, s)
      const tomb: Entity = { kind: 'task', id: TASK, rev: 9, createdRev: 1, createdBy: { userId: owner, actor: { kind: 'person' } }, deleted: true, fields: {} }
      const report = onResults(ctx, s, {
        rev: 9, clockSkewMs: 0,
        results: [{ index: 0, id: TASK, status: 'gone', reason: 'deleted', entity: tomb }],
      }, T0)
      if (owner === 'usr_bru') {
        const to = report.reminted[0]!.to
        expect(to).toStartWith('t-')
        expect(s.book.tasks[0]!.id).toBe(to)
        expect(s.book.subtasks[0]!.taskId).toBe(to)
        expect(ops(s).map((o) => o.id)).toEqual([to])
      } else {
        expect(s.book.tasks).toEqual([])
        expect(s.side.tombstones).toContain(`task:${TASK}`)
        expect(s.side.trash.length).toBeGreaterThan(0)
      }
    }
  })

  test('refused restore puts it back in the trash; an unsent delete + restore sends nothing', () => {
    const ctx = context()
    const s = state()
    seedTask(s)
    queueDelete(ctx, s, 'task', TASK, { person: true }, T0)
    queueRestore(ctx, s, 'task', TASK, { person: true }, T0)
    expect(ops(s)).toEqual([])
    expect(s.book.tasks).toHaveLength(1)
    queueDelete(ctx, s, 'task', TASK, { person: true }, T0)
    send(ctx, s)
    const report = answer(ctx, s, [{ status: 'applied' }])
    expect(report.eraseBytes).toEqual([])
    queueRestore(ctx, s, 'task', TASK, { person: true }, T0)
    expect(s.book.tasks).toHaveLength(1)
    send(ctx, s)
    answer(ctx, s, [{ status: 'refused', reason: 'not_restorable' }])
    expect(s.book.tasks).toEqual([])
    expect(s.side.trash).toHaveLength(1)
    expect(s.side.notSent[0]).toMatchObject({ op: 'restore' })
  })

  test('file bytes are only released once the delete is applied', () => {
    const ctx = context()
    const s = state()
    seedTask(s)
    s.book.files.push({ id: 'f-11111111', taskId: TASK, name: 'n', size: 1, createdAt: T0 })
    queueDelete(ctx, s, 'task', TASK, { person: true }, T0)
    send(ctx, s)
    expect(answer(ctx, s, [{ status: 'applied' }]).eraseBytes).toEqual(['f-11111111'])
  })
})

describe('pull (§5.3, §5.4, §11.4)', () => {
  test('a pull never touches a field with a pending op nor its base, and keeps this machine authors', () => {
    const ctx = context()
    const s = state()
    seedTask(s)
    s.book.comments.push({ id: 'c-11111111', taskId: TASK, author: 'meu texto', body: 'b', createdAt: T0 })
    s.side.fields[`task:${TASK}`] = { title: 2, priority: 2 }
    edit(ctx, s, (t) => { t.title = 'local' })
    const e = entityOf({ op: 'create', kind: 'task', id: TASK, at: day(9), actor: { kind: 'person' }, fields: { title: 'remoto', priority: 'urgent' } }, 11, 'usr_bru', 'mch_bru01')
    applyPage(ctx, s, startPull(s), { cursor: 11, more: false, entities: [e] }, T0)
    expect(s.book.tasks[0]).toMatchObject({ title: 'local', priority: 'urgent' })
    expect(ops(s)[0]!.base).toEqual({ title: 2 })
    expect(s.side.fields[`task:${TASK}`]).toEqual({ title: 2, priority: 11 })
    pull(ctx, s, entityOf({ op: 'create', kind: 'comment', id: 'c-11111111', at: T0, actor: { kind: 'person' }, fields: { taskId: TASK, body: 'editado' } }, 12))
    expect(s.book.comments[0]).toMatchObject({ author: 'meu texto', body: 'editado' })
  })

  test('a tombstone goes to the trash with its cascade and records a local tombstone', () => {
    const ctx = context()
    const s = state()
    seedTask(s, { links: [{ id: 'l-11111111', url: 'https://x' }] })
    seedSubtask(s)
    pull(ctx, s, { kind: 'task', id: TASK, rev: 5, createdRev: 1, createdBy: { userId: 'u', actor: { kind: 'person' } }, deleted: true, fields: {} })
    expect(s.book.tasks).toEqual([])
    expect(s.book.subtasks).toEqual([])
    expect(s.book.tombstones).toEqual([TASK])
    expect(s.side.trash.length).toBe(3)
  })

  test('a child rewritten before its parent in rev order lands once the parent does (across pages)', () => {
    const ctx = context()
    const s = state()
    const link = entityOf({ op: 'create', kind: 'link', id: 'l-11111111', at: T0, actor: { kind: 'person' }, fields: { taskId: TASK, url: 'https://x' } }, 3)
    const task = entityOf({ op: 'create', kind: 'task', id: TASK, at: T0, actor: { kind: 'person' }, fields: { title: 't', statusGroup: { status: 'todo' } } }, 10)
    const round = startPull(s)
    applyPage(ctx, s, round, { cursor: 3, more: true, entities: [link] }, T0)
    expect(s.side.orphans).toHaveLength(1)
    applyPage(ctx, s, round, { cursor: 10, more: false, entities: [task] }, T0)
    expect(s.side.orphans).toEqual([])
    expect(s.book.tasks[0]!.links).toHaveLength(1)
  })

  test('410 loop guard: a snapshot that answers 410 again stops, and a board with forgotten tombstones above it cannot loop', () => {
    const ctx = context()
    const s = state()
    s.side.cursor = 5
    const round = startPull(s)
    expect(onCursorExpired(s, round, 200)).toBe('snapshot')
    expect(onCursorExpired(s, round, 200)).toBe('stop') // full=1 must never answer 410
    const again = startPull(s)
    onCursorExpired(s, again, 200)
    // highest live rev (50) is below forgottenThrough: without the floor the next pull would be 410 again
    applyPage(ctx, s, again, { cursor: 50, more: false, entities: [] }, T0)
    expect(s.side.cursor).toBe(200)
    expect(onCursorExpired(s, again, 900)).toBe('snapshot')
    applyPage(ctx, s, again, { cursor: 900, more: false, entities: [] }, T0)
    expect(onCursorExpired(s, again, 1000)).toBe('stop') // two snapshots without a good incremental page
  })

  test('the snapshot prunes what the board forgot, keeping pending, not sent and never-synced entities', () => {
    const ctx = context()
    const s = state()
    seedTask(s)
    for (const id of ['s-forgot0001', 's-pending001', 's-notsent001', 's-local00001']) seedSubtask(s, {}, id)
    s.side.fields['task:' + TASK] = { title: 1 }
    s.side.fields['subtask:s-forgot0001'] = { title: 1 }
    s.side.fields['subtask:s-pending001'] = { title: 1 }
    s.side.fields['subtask:s-notsent001'] = { title: 1 }
    edit(ctx, s, (t) => { t.title = 'p' }, T0, 'subtask', 's-pending001')
    s.side.notSent.push({ kind: 'subtask', id: 's-notsent001', op: 'patch', reason: 'forbidden', at: T0 })
    const round = startPull(s, true)
    const task = entityOf({ op: 'create', kind: 'task', id: TASK, at: T0, actor: { kind: 'person' }, fields: { title: 't' } }, 10)
    const out = applyPage(ctx, s, round, { cursor: 10, more: false, entities: [task] }, T0)
    expect(out.pruned).toEqual(['subtask:s-forgot0001'])
    expect(s.book.subtasks.map((x) => x.id).sort()).toEqual(['s-local00001', 's-notsent001', 's-pending001'])
  })

  test('two machines closing one subtask each still advance the parent', () => {
    const ctx = context()
    const s = state()
    seedTask(s, { status: 'in_progress' })
    seedSubtask(s, { status: 'done', done: true })
    seedSubtask(s, {}, 's-other00001')
    const e = entityOf({ op: 'create', kind: 'subtask', id: 's-other00001', at: T0, actor: { kind: 'person' }, fields: { taskId: TASK, title: 'o', statusGroup: { status: 'done', done: true } } }, 8, 'usr_bru', 'mch_bru01')
    const out = applyPage(ctx, s, startPull(s), { cursor: 8, more: false, entities: [e] }, T0)
    expect(autoAdvance(ctx, s, out.touchedTasks, day(9))).toEqual([TASK])
    expect(s.book.tasks[0]).toMatchObject({ status: 'done', deliveredAt: day(9) })
    expect(ops(s)[0]!.fields).toHaveProperty('statusGroup')
  })

  test('duplicate AC keys: only the machine that created the higher createdRev renumbers', () => {
    const ac = (id: string) => ({ id, key: 'AC-1', text: id, verify: { kind: 'test' }, state: 'open' as const })
    for (const [ours, expected] of [[true, 1], [false, 0]] as const) {
      const ctx = context()
      const s = state()
      seedTask(s, { criteria: [ac('ac-aaaaaaaa'), ac('ac-bbbbbbbb')] })
      s.side.created['criterion:ac-aaaaaaaa'] = { rev: 3, ours: !ours }
      s.side.created['criterion:ac-bbbbbbbb'] = { rev: 4, ours }
      expect(renumberCriteria(ctx, s, [TASK], T0)).toHaveLength(expected)
      if (ours) expect(s.book.tasks[0]!.criteria!.map((c) => c.key)).toEqual(['AC-1', 'AC-2'])
    }
  })

  test('an unknown kind or field is ignored', () => {
    const s = state()
    seedTask(s)
    const e = entityOf({ op: 'create', kind: 'task', id: TASK, at: T0, actor: { kind: 'person' }, fields: { title: 't', shiny: 1 } }, 3)
    pull(bruno(), s, e)
    pull(bruno(), s, { ...e, kind: 'widget' as never, id: 'w-aaaaaaaa' })
    expect(s.book.tasks[0]).not.toHaveProperty('shiny')
  })
})
