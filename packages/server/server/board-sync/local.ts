/**
 * The local side of the board sync (05-board-sync §11): the app's own `TaskBook` (never a copy of it) and the §11.1 sidecar.
 *
 * PURE. Nothing here may import a module that can write a book (`task-store`, `durable-file`): the guard inventory
 * (`delivery/doors.lint.test.ts`) admits no new importer of a raw writer, so persistence is INJECTED — the sidecar is read
 * and written by `createSyncSidecarStore` inside `task-store.ts`, and the workspace book by `createTaskStore(file)`.
 */
import type {
  Attempt, HeldTextField, HistoricalSession, NativeSessionLink, Subtask, Task, TaskBook, TaskComment, TaskEvent, TaskFile, TaskLink,
  TaskThread, TextProvenance,
} from '../sessions/task-model'
import type { Criterion, TaskStatusDef, TaskTypeDef } from '@agentistics/core'
import type { BoardKind, BoardOp, Entity, SessionRef } from './wire'

export type { TaskBook as LocalBook }
export type TextField = HeldTextField
export type Marked = TextProvenance
export type LocalTask = Task
export type LocalSubtask = Subtask
export type LocalAttempt = Attempt
export type LocalComment = TaskComment
export type LocalThread = TaskThread
export type LocalFile = TaskFile
export type LocalEvent = TaskEvent
export type LocalStatus = TaskStatusDef
export type LocalType = TaskTypeDef
export type LocalHistorical = HistoricalSession
export type LocalNative = NativeSessionLink
export type LocalCriterion = Criterion
export type LocalLink = TaskLink
export type LocalDueReason = NonNullable<Task['dueReason']>
export type LocalParticipant = TaskThread['participants'][number]

/** A fleet registry row (`ManagedSession`), the fields a `reg:` link reads. Not part of the book. */
export interface RegistryRow {
  id: string
  harness: string
  taskId?: string
  subtaskId?: string
  attemptId?: string
  /** A legacy row carries only a task NAME (no `taskId`). */
  task?: string
  conversationId?: string
  linkedAt?: string
}

export interface NotSent {
  kind: BoardKind
  id: string
  op: string
  reason: string
  field?: string
  at: string
  /** The refused op, kept so the person can re-send it. */
  retry?: BoardOp
}

/** A removed local entity, restorable. `group` ties one delete's cascade together. */
export interface Trashed {
  entity: { kind: BoardKind; id: string; data: unknown; taskId?: string; subtaskId?: string }
  at: string
  group: string
}

export interface PendingOp {
  /** Monotonic order of the local writes. */
  seq: number
  op: BoardOp
  /** The delete group in the trash this op belongs to (undone when it is refused). */
  trashGroup?: string
}

export interface Inflight {
  batchId: string
  ops: PendingOp[]
  firstSentAt: string
}

/** §6.2: where this machine is in adopting a workspace's board. Persisted, so an interrupted adoption resumes (it is just a non-empty outbox). */
export interface Adoption {
  mode: 'merge' | 'fresh'
  workspaceId: string
  /** The pairing's machine id when it began: a re-pair gives a new one, and the Cloud asks again (§6.3). */
  machineId: string
  /** `prepared`: marks + idMap done (merge) · `pulled`: the full pull ended · `done`: the creates are queued. */
  phase: 'prepared' | 'pulled' | 'done'
  at: string
}

/** §11.1. The minimum list is the spec's; `created`, `released`, `orphans`, `inflight`, `nextSeq`, `readOnly` are the reference client's additions. */
export interface Sidecar {
  cursor: number
  forgottenThrough?: number
  originMachineId: string
  machineIds: string[]
  detached?: boolean
  readOnly?: boolean
  adoption?: Adoption
  /** The wire fields of every local entity as of the last sync step (`<kind>:<localId>` → fields): what local capture diffs the book against. */
  shadow?: Record<string, Record<string, unknown>>
  fields: Record<string, Record<string, number>>
  sets: Record<string, Record<string, Record<string, number>>>
  /** `createdRev` + whether this machine created it (§4.2 duplicate criterion keys). */
  created: Record<string, { rev: number; ours: boolean }>
  /** §2.2 rule 2 (0.2.1): texts that were HELD and later released by a person, per `<kind>:<localId>`. Local only, never sent. */
  released?: Record<string, string[]>
  /** Nested entities (links, criteria) pulled before their parent; retried after each page. */
  orphans: Entity[]
  idMap: Record<string, string>
  outbox: PendingOp[]
  /** The batch sent and not answered: resent byte for byte under the same batchId (§4). */
  inflight?: Inflight
  nextSeq: number
  notSent: NotSent[]
  trash: Trashed[]
  tombstones: string[]
  remote: {
    sessionRefs: Record<string, SessionRef & { harness?: string; taskId?: string; subtaskId?: string }>
    files: Record<string, { machineId: string }>
    attachments: Record<string, { name: string; size?: number }[]>
  }
}

export const newSidecar = (machineId: string): Sidecar => ({
  cursor: 0,
  originMachineId: machineId,
  machineIds: [machineId],
  fields: {},
  sets: {},
  created: {},
  orphans: [],
  idMap: {},
  outbox: [],
  nextSeq: 1,
  notSent: [],
  trash: [],
  tombstones: [],
  remote: { sessionRefs: {}, files: {}, attachments: {} },
})

export interface SyncState {
  book: TaskBook
  side: Sidecar
}

export const keyOf = (kind: BoardKind, wireId: string): string => `${kind}:${wireId}`
