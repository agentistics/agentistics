/**
 * M2 (local → wire) and M3 (wire → local) against every case of the vendored contract fixture `board-roundtrip.json`.
 * The cases that need the outbox or the pull loop (clamped time, results, late delete, 410) are phase 2 (M4–M6).
 */
import { describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { takeEntity } from './apply'
import { getRecord, listRecords } from './book'
import { computeIdMap, legacyWireId, regLinkId } from './ids'
import { assertSendable, createOp, registryOp } from './ops'
import { projectRecord } from './project'
import { deriveMarks, releaseHeld } from './text'
import type { BoardKind, BoardOp, Entity } from './wire'
import { bruno, caseNamed, context, entityOf, opOf, pull, roundtrip, seedSubtask, seedTask, state, SUB, T0, TASK } from './world.testing'

const covered = new Set<string>()
const kase = (prefix: string) => {
  const c = caseNamed(prefix)
  covered.add(c.name)
  return c
}
const phase2 = (prefix: string) => { covered.add(caseNamed(prefix).name) }

/** wire → local → wire on the machine that wrote it, and on the other machine. */
function roundTrips(wireOps: BoardOp[], userId = 'usr_ana', machineId = 'mch_ana01'): void {
  for (const op of wireOps.filter(o => o.op === 'create' || o.op === 'append')) {
    for (const [ctx, mine] of [[context(), machineId], [bruno(), 'mch_bru01']] as const) {
      const s = state(mine)
      seedTask(s)
      seedSubtask(s)
      if (op.kind === 'task') s.book.tasks = []
      if (op.kind === 'subtask') s.book.subtasks = []
      takeEntity(ctx, s, entityOf(op, 50, userId, machineId), { at: op.at })
      if (op.kind === 'sessionLink' && (mine !== machineId || op.id.startsWith('reg:'))) {
        if (mine !== machineId) expect(s.side.remote.sessionRefs[`sessionLink:${op.id}`]).toBeDefined()
        continue
      }
      const rec = getRecord(s.book, op.kind, op.id)
      expect(rec, `${op.kind} ${op.id} applied on ${mine}`).toBeDefined()
      expect(s.side.fields[`${op.kind}:${op.id}`]).toBeDefined()
      if (mine !== machineId) continue
      const back = projectRecord(ctx, s, op.kind, rec!)
      for (const [name, value] of Object.entries(op.fields!)) {
        if (name === 'attachments' || name === 'met' || (op.kind === 'comment' && name === 'session' && !back.session)) continue
        if (op.kind === 'subtask' && value === null) continue
        expect(back[name], `${op.kind}.${name}`).toEqual(value as never)
      }
    }
  }
}

/** The §4 order of a first adoption, without the network: every local entity as a create (phase 3 owns the real one). */
const KIND_ORDER: BoardKind[] = ['status', 'type', 'task', 'subtask', 'thread', 'comment', 'link', 'attempt', 'file', 'criterion', 'sessionLink', 'event']
function adoptionOps(s: ReturnType<typeof state>, ctx = context()): BoardOp[] {
  // §6.2 step 5: `at` = the entity's local updatedAt/createdAt (the adoption time for status/type); the actor is no known person (no label)
  const at = (d: Record<string, unknown>): string => (d.updatedAt ?? d.createdAt ?? T0) as string
  return KIND_ORDER.flatMap(kind => listRecords(s.book, kind).map(r => opOf(ctx, s, kind, r.data.id, { author: 'adoption' }, at(r.data))))
}

describe('roundtrip.json · M2 local → wire, M3 wire → local', () => {
  test('composer request subtask: the text never travels (§2.2)', () => {
    const c = kase('composer request subtask')
    const ctx = context()
    const s = state()
    seedTask(s)
    s.book.subtasks.push(c.local.subtask)
    s.book.events.push(c.local.event)
    const ops = [
      opOf(ctx, s, 'subtask', SUB, { session: 'sess-lead' }, c.wire.ops[0].at),
      opOf(ctx, s, 'event', c.local.event.id, { author: c.local.event.actor }, c.wire.ops[1].at),
    ]
    expect(ops).toEqual(c.wire.ops)
    const sent = JSON.stringify(ops)
    for (const secret of ['Corrigir', 'ownerRequest', 'Líder', 'pedidoId']) expect(sent).not.toContain(secret)
    roundTrips(c.wire.ops)
  })

  test('person renames the request card: only the title is released (rule 3)', () => {
    const c = kase('person renames the request card')
    const ctx = context()
    const s = state()
    seedTask(s)
    seedSubtask(s, { title: 'old', notes: 'texto do pedido', textFrom: 'ownerRequest', textHeld: ['title', 'notes'] })
    const sub = s.book.subtasks[0]!
    const before = projectRecord(ctx, s, 'subtask', getRecord(s.book, 'subtask', SUB)!)
    expect(before.title).toBeUndefined()
    expect(before.textFrom).toBe('request')
    expect(before.notes).toBeUndefined()
    sub.title = c.local.patch.title
    releaseHeld(sub, ['title'], 'person')
    const after = projectRecord(ctx, s, 'subtask', getRecord(s.book, 'subtask', SUB)!)
    // the diff the outbox will send: the new title, textFrom cleared; notes still never travel
    expect(after.title).toBe(c.wire.ops[0].fields.title)
    expect(after.textFrom).toBeUndefined()
    expect(c.wire.ops[0].fields.textFrom).toBeNull()
    expect(after.notes).toBeUndefined()
    expect(sub.textFrom).toBe(c.local.after.textFrom)
    expect(sub.textHeld).toEqual(c.local.after.textHeld)

    const other = state('mch_bru01')
    seedTask(other)
    seedSubtask(other, { title: 'Pedido de Ana · 14:02', textFrom: 'ownerRequest', textHeld: ['title'] })
    pull(bruno(), other, entityOf(c.wire.ops[0], 20))
    expect(other.book.subtasks[0]!.title).toBe(c.local.patch.title)
    expect(other.book.subtasks[0]!.textFrom).toBeUndefined()
  })

  test('a session editing a held field releases nothing', () => {
    const s = state()
    seedTask(s)
    seedSubtask(s, { textFrom: 'ownerRequest', textHeld: ['title', 'notes'] })
    const sub = s.book.subtasks[0]!
    sub.notes = 'restates the request'
    releaseHeld(sub, ['notes'], 'session')
    expect(sub.textHeld).toEqual(['title', 'notes'])
    expect(projectRecord(context(), s, 'subtask', getRecord(s.book, 'subtask', SUB)!).notes).toBeUndefined()
  })

  test('handback comment with an attachment', () => {
    const c = kase('handback comment')
    const ctx = context()
    const s = state()
    seedTask(s)
    seedSubtask(s)
    s.book.comments.push(c.local.comment)
    const op = opOf(ctx, s, 'comment', c.local.comment.id, { author: c.local.comment.author }, c.wire.ops[0].at)
    expect([op]).toEqual(c.wire.ops)
    expect(JSON.stringify(op)).not.toContain('/home/ana')
    roundTrips(c.wire.ops)

    const other = state('mch_bru01')
    seedTask(other)
    pull(bruno(), other, entityOf(c.wire.ops[0], 5))
    const got = other.book.comments[0]!
    expect(got.author).toBe('Sessão de Ana · Claude Code · 16:00')
    expect(got.sessionId).toBeUndefined()
    expect(got.remoteAttachments).toEqual([{ name: 'print.png', size: 48213 }])
    expect(other.side.remote.sessionRefs['comment:c-77aa88bb99']?.ref).toBe('1567e9ed1d')
  })

  test('pull: a subtask filed on another machine stays a remote ref', () => {
    const c = kase('pull: a subtask filed')
    const ctx = context()
    const s = state()
    seedTask(s)
    takeEntity(ctx, s, c.wire.entity as Entity, { at: T0 })
    const sub = s.book.subtasks[0]!
    expect(sub).toMatchObject(c.local.subtask)
    expect(sub.sessionId).toBeUndefined()
    expect(s.side.fields['subtask:s-b0b0b0b0b0']).toEqual(c.local.sidecar.fields['subtask:s-b0b0b0b0b0'])
    expect(s.side.sets['subtask:s-b0b0b0b0b0']).toEqual(c.local.sidecar.sets['subtask:s-b0b0b0b0b0'])
    expect(s.side.remote.sessionRefs).toEqual(c.local.sidecar.remote.sessionRefs)
    expect(projectRecord(ctx, s, 'subtask', getRecord(s.book, 'subtask', sub.id)!).session).toBeUndefined()
  })

  test('legacy task: per-person wire id in a team workspace, unchanged in the personal one', () => {
    const c = kase('legacy task')
    for (const personal of [false, true]) {
      const ctx = context({ personal })
      const s = state()
      s.book.tasks.push({ ...c.local.task, status: 'todo', createdAt: T0, updatedAt: T0 })
      computeIdMap(s, ctx)
      const op = opOf(ctx, s, 'task', c.local.task.id, { person: true }, T0)
      const expected = personal ? c.local.task.id : `legacy-${createHash('sha256').update(`usr_ana\n${c.local.task.id}`).digest('hex').slice(0, 10)}`
      expect(op.id).toBe(expected)
      if (!personal) expect(s.side.idMap[c.local.task.id]).toBe(legacyWireId('usr_ana', c.local.task.id))
      // wire → local: lands on the same local task, not as a second copy
      pull(ctx, s, entityOf(op, 3))
      expect(s.book.tasks.map(t => t.id)).toEqual([c.local.task.id])
    }
  })

  test('native session link with usage', () => {
    const c = kase('native session link')
    const ctx = context()
    const s = state()
    seedTask(s)
    s.book.nativeSessions.push(c.local.nativeSession)
    const op = opOf(ctx, s, 'sessionLink', c.local.nativeSession.id, { system: 'engine' }, c.wire.ops[0].at)
    expect([op]).toEqual(c.wire.ops)
    roundTrips(c.wire.ops)
    pull(ctx, s, entityOf(c.wire.ops[0], 8))
    expect(s.book.nativeSessions[0]).toMatchObject({ label: 'Corrigir login', cwd: '/home/ana/proj' })
  })

  test('clamped time / results / late delete / 410 are exercised in roundtrip-phase2.test.ts', () => {
    phase2('clamped time')
    phase2('results the client must handle')
    phase2('late delete refused')
    phase2('410 and the full snapshot')
    expect(caseNamed('clamped time').table.length).toBeGreaterThan(0)
  })

  test('adoption: the mark is derived from an existing book, and its text never travels (N1)', () => {
    const c = kase('existing book at adoption')
    const ctx = context()
    const s = state()
    s.book.subtasks.push({ ...c.local.before.subtask, status: 'todo', done: false, createdAt: '2026-11-20T10:00:00.000Z', updatedAt: '2026-11-20T10:00:00.000Z' })
    seedTask(s)
    expect(deriveMarks(s.book)).toEqual(['s-0ld0000001'])
    expect(s.book.subtasks[0]).toMatchObject(c.local.after.subtask)
    const ops = adoptionOps(s, ctx).filter(o => o.kind === 'subtask')
    expect(ops).toEqual(c.wire.ops)
    roundTrips(c.wire.ops)
  })

  test('a product event on the task names a held subtask title: neutral reference (N2)', () => {
    const c = kase('product event on the TASK')
    const ctx = context()
    const s = state()
    seedTask(s)
    seedSubtask(s, { title: 'Corrigir o login que trava quando o token do clie', textFrom: 'ownerRequest', textHeld: ['title', 'notes'] })
    s.book.events.push(c.local.event)
    const op = opOf(ctx, s, 'event', c.local.event.id, { person: true }, c.wire.ops[0].at)
    expect([op]).toEqual(c.wire.ops)
    roundTrips(c.wire.ops)
  })

  test('marked subtask received elsewhere: synthetic local title, never sent (N8)', () => {
    const c = kase('marked subtask received')
    const ctx = bruno()
    const s = state('mch_bru01')
    seedTask(s)
    takeEntity(ctx, s, c.wire.entity as Entity, { at: T0 })
    const sub = s.book.subtasks[0]!
    expect(sub).toMatchObject(c.local.subtask)
    const fields = projectRecord(ctx, s, 'subtask', getRecord(s.book, 'subtask', sub.id)!)
    expect(fields.title).toBeUndefined()
    expect(fields.textFrom).toBe('request')

    // on Ana's machine the same pull never clears the local text
    const mine = state()
    seedTask(mine)
    seedSubtask(mine, { title: 'meu título', notes: 'minhas notas', textFrom: 'ownerRequest', textHeld: ['title', 'notes'] })
    takeEntity(context(), mine, c.wire.entity as Entity, { at: T0 })
    expect(mine.book.subtasks[0]).toMatchObject({ title: 'meu título', notes: 'minhas notas', textHeld: ['title', 'notes'] })
  })

  test('task with labels, type, claim', () => {
    const c = kase('task with labels, type, claim')
    const ctx = context()
    const s = state()
    s.book.tasks.push(structuredClone(c.local.task))
    const create = opOf(ctx, s, 'task', TASK, { person: true }, c.wire.ops[0].at)
    expect(create).toEqual(c.wire.ops[0])
    roundTrips([c.wire.ops[0]])
    // the claim and label patches of ops[1] / ops[2] are the outbox's (phase 2); here the pull side:
    const other = state('mch_bru01')
    const e = entityOf(c.wire.ops[0], 4)
    e.fields.claim = {
      v: { holder: { userId: 'usr_ana', machineId: 'mch_ana01', actor: c.wire.ops[1].actor }, at: '2026-12-09T09:00:00.000Z', expiresAt: '2026-12-09T10:00:00.000Z', note: 'pegando' },
      rev: 4, at: T0, by: e.createdBy,
    }
    pull(bruno(), other, e)
    expect(other.book.tasks[0]!.claim).toEqual({ by: 'Sessão de Ana · Claude Code · 09:00', at: '2026-12-09T09:00:00.000Z', expiresAt: '2026-12-09T10:00:00.000Z', note: 'pegando' })
    expect(other.book.tasks[0]!.labels).toEqual(['cloud'])
  })

  test('link, attempt, file', () => {
    const c = kase('link, attempt, file')
    const ctx = context()
    const s = state()
    seedTask(s, { links: [{ id: 'l-aa11bb22cc', url: 'https://example.com/pr/1', label: 'PR', kind: 'pr' }] })
    s.book.attempts.push({ id: 'a-aa11bb22cc', taskId: TASK, label: 'Opus', config: { harness: 'claude', model: 'claude-opus-5-5' }, status: 'running', startedAt: '2026-12-09T10:00:00.000Z', updatedAt: T0 })
    s.book.files.push({ id: 'f-aa11bb22cc', taskId: TASK, name: 'spec.pdf', size: 10240, kind: 'pdf', createdAt: '2026-12-09T10:00:00.000Z' })
    const ops = ([['link', 'l-aa11bb22cc'], ['attempt', 'a-aa11bb22cc'], ['file', 'f-aa11bb22cc']] as [BoardKind, string][])
      .map(([kind, id]) => opOf(ctx, s, kind, id, { person: true }, '2026-12-09T10:00:00.000Z'))
    expect(ops).toEqual(c.wire.ops)
    roundTrips(c.wire.ops)
    const other = state('mch_bru01')
    seedTask(other)
    pull(bruno(), other, entityOf(c.wire.ops[2], 9))
    expect(other.book.files[0]!.remote).toEqual({ machineId: 'mch_ana01' })
  })

  test('criterion met by a session (N4)', () => {
    const c = kase('criterion met')
    const ctx = context()
    const s = state()
    seedTask(s, { criteria: [c.local.criterion] })
    const op = opOf(ctx, s, 'criterion', c.local.criterion.id, { session: '1567e9ed1d' }, c.wire.ops[0].at)
    expect([op]).toEqual(c.wire.ops)
    roundTrips(c.wire.ops)
    const other = state('mch_bru01')
    seedTask(other)
    pull(bruno(), other, entityOf(c.wire.ops[0], 9))
    expect(other.book.tasks[0]!.criteria![0]!.met!.by).toBe('Sessão de Ana · Claude Code · 19:00')
    // the same criterion back on Ana's machine keeps the local text (§5.3)
    pull(ctx, s, entityOf(c.wire.ops[0], 9))
    expect(s.book.tasks[0]!.criteria![0]!.met!.by).toBe('worker U8 r3 (6bc1462ebd)')
  })

  test('notice thread with participants (N6, S9)', () => {
    const c = kase('notice thread')
    const ctx = context()
    const s = state()
    seedTask(s)
    s.book.threads.push({
      id: 'th-aa11bb22cc', taskId: TASK, title: 'Aviso do líder', kind: 'notice', openedBy: 'worker U8 r2 (1567e9ed1d)',
      createdAt: '2026-12-09T19:00:00.000Z', mutedSessions: ['x'],
      participants: [{ sessionId: '1567e9ed1d', harness: 'claude', joinedAt: '2026-12-09T19:00:00.000Z', label: 'worker' }],
    })
    const op = opOf(ctx, s, 'thread', 'th-aa11bb22cc', { session: '1567e9ed1d' }, c.wire.ops[0].at)
    expect([op]).toEqual(c.wire.ops)
    roundTrips(c.wire.ops)
    const other = state('mch_bru01')
    seedTask(other)
    const b = bruno()
    pull(b, other, entityOf(c.wire.ops[0], 9))
    expect(other.book.threads[0]!.participants).toMatchObject(c.local.onBruno.participants)
    // and the remote:<m>:<ref> participant goes back as the same SessionRef
    const back = projectRecord(b, other, 'thread', getRecord(other.book, 'thread', 'th-aa11bb22cc')!)
    expect((back.participants as any[])[0].session).toEqual({ machineId: 'mch_ana01', ref: '1567e9ed1d' })
  })

  test('status with a hand-picked stage, type (N5)', () => {
    const c = kase('status with a hand-picked stage')
    const ctx = context()
    const s = state()
    s.book.statuses.push({ id: 'qa', label: 'QA', color: '#a855f7', protected: false, order: 3, stage: 'qa' })
    s.book.types.push({ id: 'core', label: 'Core', color: '#3b82f6', order: 0 })
    const ops = [
      opOf(ctx, s, 'status', 'qa', { person: true }, '2026-12-09T08:00:00.000Z'),
      opOf(ctx, s, 'type', 'core', { person: true }, '2026-12-09T08:00:00.000Z'),
    ]
    expect(ops).toEqual(c.wire.ops)
    roundTrips(c.wire.ops)
  })

  test('subtask due move with reason (N5)', () => {
    const c = kase('subtask due move')
    const ctx = context()
    const s = state()
    seedTask(s)
    seedSubtask(s, { dueDate: '2026-12-12' })
    const sub = s.book.subtasks[0]!
    sub.dueDate = c.local.subtask.dueDate
    sub.dueReason = c.local.subtask.dueReason
    const after = projectRecord(ctx, s, 'subtask', getRecord(s.book, 'subtask', SUB)!)
    // `requested` is a local retry marker and `by` the field's Author: neither is in the wire value
    expect(after.dueDate).toBe(c.wire.ops[0].fields.dueDate)
    expect(after.dueReason).toEqual(c.wire.ops[0].fields.dueReason)
    const other = state('mch_bru01')
    seedTask(other)
    seedSubtask(other)
    pull(bruno(), other, entityOf({ ...c.wire.ops[0], op: 'create' }, 20))
    expect(other.book.subtasks[0]!.dueReason).toEqual({ at: '2026-12-10T09:00:00.000Z', reason: 'revisão r3', from: '2026-12-12', to: '2026-12-13', by: 'Ana' })
  })

  test('registry and historical session links (N9, S11)', () => {
    const c = kase('registry and historical')
    const ctx = context()
    const s = state()
    seedTask(s)
    seedSubtask(s)
    const named = 'legacy-9d8c7b6a5f'
    // the JSON's id is illustrative: the app derives it from the name
    const legacyLocal = `legacy-${createHash('sha256').update('Refactor').digest('hex').slice(0, 10)}`
    s.book.tasks.push({ id: legacyLocal, title: 'Refactor', status: 'todo', createdAt: T0, updatedAt: T0 })
    s.side.idMap[legacyLocal] = named
    const rows = c.local.registry
    s.book.historicalSessions.push({ id: 'hist:conv-hist-1', harness: 'claude', linkedAt: '2026-12-09T18:00:00.000Z', ...c.local.historical })
    const got = [
      registryOp(ctx, s, { ...rows[0], linkedAt: '2026-12-09T16:00:00.000Z' }, { system: 'flow' }, '2026-12-09T16:00:00.000Z')!,
      registryOp(ctx, s, { ...rows[1], linkedAt: '2026-12-01T10:00:00.000Z' }, { system: 'flow' }, '2026-12-01T10:00:00.000Z')!,
      opOf(ctx, s, 'sessionLink', 'hist:conv-hist-1', { person: true }, '2026-12-09T18:00:00.000Z'),
    ]
    const want = (c.wire.ops as BoardOp[]).map((o, i) => (i < 2 ? { ...o, id: regLinkId('mch_ana01', (o.fields!.session as any).ref) } : o))
    expect(got).toEqual(want)
    expect(JSON.stringify(got)).not.toContain('purgada')
    roundTrips(want)
    // a purged row (absent from the registry) sends nothing: adoption makes no `reg:` op out of the book alone (N9)
    expect(adoptionOps(s, ctx).filter(o => o.id.startsWith('reg:'))).toEqual([])
  })

  test('every case of the file has a test', () => {
    expect([...covered].sort()).toEqual(roundtrip.cases.map(c => c.name).sort())
  })
})

describe('wire shape (§2.1)', () => {
  test('no refused name travels at any depth', () => {
    const banned = ['ownerRequest', 'stagedSession', 'prompt', 'cwd', 'path', 'deliveries', 'mutedSessions', 'conversation', 'turns', 'overdueNotice', 'restoredBy', 'repoFromSession']
    const ctx = context()
    const s = state()
    seedTask(s, { repo: 'x', repoSource: 'inherited', repoFromSession: 'a', overdueNotice: { day: 'd' }, shared: true })
    seedSubtask(s, { ownerRequest: { text: 'x' }, stagedSession: { prompt: 'p', cwd: '/x' }, restoredBy: 'guard' })
    s.book.comments.push({ id: 'c-11111111', taskId: TASK, author: 'x', body: 'SECRET', createdAt: T0, deliveries: [{}] as never, attachments: [{ name: 'a', path: '/x' }] as never })
    const ops = adoptionOps(s, ctx)
    const keys: string[] = []
    const walk = (v: unknown) => {
      if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { keys.push(k); walk(x) }
    }
    walk(ops)
    expect(keys.filter(k => banned.includes(k))).toEqual([])
    expect(JSON.stringify(ops)).not.toContain('SECRET')
    for (const op of ops) expect(() => assertSendable(op)).not.toThrow()
  })

  test('a refused name in an op is caught with its full dotted path from the op root', () => {
    const op: BoardOp = { op: 'create', kind: 'subtask', id: 's-aaaaaaaa', at: T0, actor: { kind: 'person' }, fields: { stagedSession: { prompt: 'p' } } }
    expect(() => assertSendable(op)).toThrow(/fields\.stagedSession/)
    const deep: BoardOp = { ...op, fields: { attachments: [{ name: 'a', path: '/x' }] } }
    expect(() => assertSendable(deep)).toThrow(/fields\.attachments\[0\]\.path/)
    expect(createOp(context(), state(), 'task', 't-missing0000', { person: true }, T0)).toBeNull()
  })
})
