/** Fixtures of the board-sync tests (05-board-sync 0.2.2). Driven by the vendored contract fixture `board-roundtrip.json`. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TaskBook } from '../sessions/task-model'
import { takeEntity } from './apply'
import type { ClientContext } from './context'
import { newSidecar, type SyncState } from './local'
import { createOp } from './ops'
import type { ActorHint } from './project'
import type { BoardKind, BoardOp, Entity } from './wire'

export const roundtrip = JSON.parse(
  readFileSync(join(import.meta.dir, '../../../contract/fixtures/v1/board-roundtrip.json'), 'utf8'),
) as { context: any; cases: any[] }

export const caseNamed = (prefix: string): any => {
  const found = roundtrip.cases.find(c => c.name.startsWith(prefix))
  if (!found) throw new Error(`no roundtrip case starting with "${prefix}"`)
  return found
}

export const TASK = 't-1a2b3c4d5e'
export const SUB = 's-9f2c1a7e30'
export const T0 = '2026-12-09T09:00:00.000Z'

export const emptyBook = (): TaskBook => ({
  tasks: [], attempts: [], comments: [], threads: [], subtasks: [], files: [], historicalSessions: [], nativeSessions: [],
  statuses: [], types: [], events: [], tombstones: [],
})

let n = 0
export function context(over: Partial<ClientContext> = {}): ClientContext {
  return {
    machineId: 'mch_ana01',
    userId: 'usr_ana',
    personal: false,
    people: roundtrip.context.people,
    sessions: [
      { id: '1567e9ed1d', harness: 'claude', title: 'worker U8 r2 (1567e9ed1d)' },
      { id: '6bc1462ebd', harness: 'claude', title: 'worker U8 r3 (6bc1462ebd)' },
      { id: 'sess-lead', conversationId: 'conv-1', harness: 'claude', title: 'Líder do Cloud' },
    ],
    scrub: s => s.replaceAll('SECRET', 'vault://x'),
    randomHex: () => `${++n}`.padStart(10, '0'),
    newBatchId: () => `batch-${`${++n}`.padStart(12, '0')}`,
    attachmentSize: () => 48213,
    ...over,
  }
}

export const bruno = (over: Partial<ClientContext> = {}): ClientContext =>
  context({ machineId: 'mch_bru01', userId: 'usr_bru', sessions: [], ...over })

export const state = (machineId = 'mch_ana01'): SyncState => ({ book: emptyBook(), side: newSidecar(machineId) })

export const seedTask = (s: SyncState, extra: Record<string, unknown> = {}): void => {
  s.book.tasks.push({ id: TASK, title: 'Sync do quadro', status: 'todo', createdAt: T0, updatedAt: T0, ...extra })
}

export const seedSubtask = (s: SyncState, extra: Record<string, unknown> = {}, id = SUB): void => {
  s.book.subtasks.push({ id, taskId: TASK, title: 'Peça', status: 'todo', done: false, createdAt: T0, updatedAt: T0, ...extra })
}

/** The create/append op of one local entity, as the phase-2 outbox will queue it. */
export function opOf(ctx: ClientContext, s: SyncState, kind: BoardKind, lid: string, by: ActorHint, at: string): BoardOp {
  const op = createOp(ctx, s, kind, lid, by, at)
  if (!op) throw new Error(`${kind} ${lid} is not in the book`)
  return op
}

/** What the Cloud would answer for a create: the op's fields as an entity, stamped with the machine's author. */
export function entityOf(op: BoardOp, rev: number, userId = 'usr_ana', machineId = 'mch_ana01'): Entity {
  const by = { userId, machineId, actor: op.actor }
  return {
    kind: op.kind, id: op.id, rev, createdRev: rev, createdBy: by,
    fields: Object.fromEntries(Object.entries(op.fields ?? {}).map(([k, v]) => [k, {
      v, rev, at: op.at, by,
      ...(k === 'blockedBy' || k === 'labels' ? { items: Object.fromEntries((v as string[]).map(x => [x, rev])) } : {}),
    }])),
  }
}

export const pull = (ctx: ClientContext, s: SyncState, e: Entity): void => {
  takeEntity(ctx, s, e, { at: T0 })
}
