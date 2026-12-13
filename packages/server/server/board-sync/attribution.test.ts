import { expect, test } from 'bun:test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTaskStore } from '../sessions/task-store'
import { flowContext, unattributedContext, type GuardContext } from '../delivery/guard'
import { captureLocal, refreshShadow } from './capture'
import { context, state, TASK, T0 } from './world.testing'
import { pendingOps } from './outbox'
import { displayActor } from './apply'
import { HARNESS_LABELS, HARNESS_ORDER } from '@agentistics/core'

test('workspace doors persist proven actors across a restart, for captured creates, edits and deletes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'board-attribution-'))
  const file = join(dir, 'tasks.ws_test.json')
  const ctx = context()
  const cases: [GuardContext, object][] = [
    [flowContext(), { kind: 'system', label: 'flow' }],
    [{ principal: { kind: 'session', id: 'sess-lead', via: 'token' } }, { kind: 'session', harness: 'claude', session: { ref: 'sess-lead' } }],
    [{ principal: { kind: 'owner', via: 'legacy-browser' } }, { kind: 'person', label: 'Ana' }],
    [unattributedContext(), { kind: 'person' }],
  ]
  for (const [guard, actor] of cases) {
    const store = createTaskStore(file)
    const s = state()
    await store.adoptBook(s.book)
    await store.upsertTask({ id: TASK, title: 'first', status: 'todo', createdAt: T0, updatedAt: T0 }, guard)
    s.book = structuredClone(await createTaskStore(file).read())
    captureLocal(ctx, s, T0)
    expect(pendingOps(s)[0]!.op.actor).toMatchObject(actor)
    if (guard.principal.kind === 'unattributed') expect(pendingOps(s)[0]!.op.actor).toEqual({ kind: 'person' })
    s.side.outbox = []
    s.side.fields[`task:${TASK}`] = { title: 1 }
    refreshShadow(ctx, s)
    await store.patchTask(TASK, { title: 'edited' }, { guard })
    s.book = structuredClone(await createTaskStore(file).read())
    captureLocal(ctx, s, T0)
    expect(pendingOps(s)[0]!.op).toMatchObject({ op: 'patch', actor })
    s.side.outbox = []
    await store.removeTask(TASK, undefined, { guard })
    s.book = structuredClone(await createTaskStore(file).read())
    captureLocal(ctx, s, T0)
    expect(pendingOps(s)[0]!.op).toMatchObject({ op: 'delete', actor })
    expect(JSON.stringify(pendingOps(s))).not.toContain('Líder do Cloud')
  }
})

test('an older comment door still resolves its free-text author to a known session', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'board-author-'))
  const file = join(dir, 'tasks.ws_test.json')
  const store = createTaskStore(file)
  await store.addComment({ id: 'c-comment01', taskId: TASK, author: 'Líder do Cloud', body: 'A public update', createdAt: T0 })
  const s = state()
  s.book = structuredClone(await createTaskStore(file).read())
  captureLocal(context(), s, T0)
  expect(pendingOps(s)[0]!.op.actor).toMatchObject({ kind: 'session', session: { ref: 'sess-lead' } })
  expect(JSON.stringify(pendingOps(s))).not.toContain('Líder do Cloud')
})

test('remote actor labels use the existing catalogue for every harness', () => {
  for (const id of HARNESS_ORDER) expect(displayActor(context(), 'usr_ana', { kind: 'session', harness: id }, T0)).toContain(` · ${HARNESS_LABELS[id]} · `)
  expect(displayActor(context(), 'usr_ana', { kind: 'session', harness: 'native' }, T0)).toContain(` · ${HARNESS_LABELS.agentistics} · `)
})
