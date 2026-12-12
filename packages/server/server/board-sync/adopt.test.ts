/** U8 phase 3 · M7 — §6 adoption and lifecycle (pure parts). */
import { describe, expect, test } from 'bun:test'
import { activeBook, freshSidecar, prepareMerge, queueAdoption, rememberMachine } from './adopt'
import { keyOf } from './local'
import { context, seedSubtask, seedTask, state, SUB, T0, TASK } from './world.testing'

const NOW = '2026-12-10T10:00:00.000Z'

describe('merge adoption (§6.2)', () => {
  test('every local entity the board lacks is queued as a create, with its own time', () => {
    const ctx = context()
    const s = state()
    seedTask(s)
    seedSubtask(s)
    prepareMerge(ctx, s)
    const n = queueAdoption(ctx, s, [], NOW)
    expect(n).toBe(2)
    expect(s.side.outbox.map(p => `${p.op.op}:${p.op.kind}`)).toEqual(['create:task', 'create:subtask'])
    expect(s.side.outbox[0]!.op.at).toBe(T0)
  })

  test('an entity the pull already brought (it has a rev) is not created again', () => {
    const ctx = context()
    const s = state()
    seedTask(s)
    s.side.fields[keyOf('task', TASK)] = { title: 3 }
    prepareMerge(ctx, s)
    expect(queueAdoption(ctx, s, [], NOW)).toBe(0)
  })

  test('an interrupted adoption resumes without repeating: queued and in-flight creates are skipped', () => {
    const ctx = context()
    const s = state()
    seedTask(s)
    seedSubtask(s)
    prepareMerge(ctx, s)
    queueAdoption(ctx, s, [], NOW)
    expect(queueAdoption(ctx, s, [], NOW)).toBe(0)
    s.side.inflight = { batchId: 'b1', ops: s.side.outbox.splice(0), firstSentAt: NOW }
    expect(queueAdoption(ctx, s, [], NOW)).toBe(0)
    expect(s.side.outbox).toHaveLength(0)
  })

  test('a Pedido do dono card is marked before anything is queued, so its title never travels', () => {
    const ctx = context()
    const s = state()
    seedTask(s, { title: 'Pedido do dono · corrigir o login do cliente X' })
    prepareMerge(ctx, s)
    queueAdoption(ctx, s, [], NOW)
    const op = s.side.outbox[0]!.op
    expect(op.fields?.title).toBeUndefined()
    expect(op.fields?.textFrom).toBe('request')
  })

  test('a local legacy- task of a team workspace gets a per-person wire id before the pull', () => {
    const ctx = context()
    const s = state()
    seedTask(s, { id: 'legacy-abcdef' })
    prepareMerge(ctx, s)
    expect(s.side.idMap['legacy-abcdef']).toMatch(/^legacy-/)
    expect(s.side.idMap['legacy-abcdef']).not.toBe('legacy-abcdef')
    queueAdoption(ctx, s, [], NOW)
    expect(s.side.outbox[0]!.op.id).toBe(s.side.idMap['legacy-abcdef']!)
  })

  test('a registry row becomes a reg: session link create', () => {
    const ctx = context()
    const s = state()
    seedTask(s)
    prepareMerge(ctx, s)
    queueAdoption(ctx, s, [{ id: 'sess-lead', harness: 'claude', taskId: TASK, conversationId: 'conv-1' }], NOW)
    const link = s.side.outbox.find(p => p.op.kind === 'sessionLink')
    expect(link?.op.id?.startsWith('reg:')).toBe(true)
    expect(link?.op.op).toBe('create')
  })

  test('a subtask is queued after its parent', () => {
    const ctx = context()
    const s = state()
    seedTask(s)
    seedSubtask(s)
    prepareMerge(ctx, s)
    queueAdoption(ctx, s, [], NOW)
    const kinds = s.side.outbox.map(p => p.op.kind)
    expect(kinds.indexOf('task')).toBeLessThan(kinds.indexOf('subtask'))
    expect(s.side.outbox[1]!.op.fields?.taskId).toBe(TASK)
    expect(SUB).toBeTruthy()
  })
})

describe('fresh and return (§6.2/§6.4)', () => {
  test('fresh starts empty; re-pairing keeps the machine identity', () => {
    const prev = { originMachineId: 'mch_old', machineIds: ['mch_old'] }
    const side = freshSidecar('mch_new', prev)
    expect(side.cursor).toBe(0)
    expect(side.outbox).toHaveLength(0)
    expect(side.originMachineId).toBe('mch_old')
    expect(side.machineIds).toEqual(['mch_old', 'mch_new'])
    expect(freshSidecar('mch_new').machineIds).toEqual(['mch_new'])
  })

  test('rememberMachine is idempotent', () => {
    const side = freshSidecar('mch_a')
    rememberMachine(side, 'mch_b')
    rememberMachine(side, 'mch_b')
    expect(side.machineIds).toEqual(['mch_a', 'mch_b'])
  })

  test('the active book is the workspace one only while the flow is on, adopted and not denied', () => {
    expect(activeBook({ flowOn: false, workspaceId: 'ws_1', adopted: true })).toEqual({ book: 'personal' })
    expect(activeBook({ flowOn: true, workspaceId: 'ws_1', adopted: false })).toEqual({ book: 'personal' })
    expect(activeBook({ flowOn: true, workspaceId: 'ws_1', adopted: true, denied: true })).toEqual({ book: 'personal' })
    expect(activeBook({ flowOn: true, workspaceId: 'ws_1', adopted: true })).toEqual({ book: 'workspace', workspaceId: 'ws_1' })
  })
})
