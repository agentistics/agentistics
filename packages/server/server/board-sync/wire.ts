/**
 * Wire shapes of the board sync (05-board-sync 0.2.1, drafts/board-sync-0.2.yaml). Requests are closed; responses are open
 * (a client ignores unknown kinds, fields and keys, §1), so response types only name what the client reads.
 */

export type BoardKind =
  | 'task' | 'subtask' | 'link' | 'attempt' | 'comment' | 'thread' | 'file'
  | 'criterion' | 'sessionLink' | 'event' | 'status' | 'type'

export const BOARD_KINDS: readonly BoardKind[] = [
  'task', 'subtask', 'link', 'attempt', 'comment', 'thread', 'file', 'criterion', 'sessionLink', 'event', 'status', 'type',
]

export type OpName = 'create' | 'patch' | 'append' | 'delete' | 'restore' | 'claim' | 'release'

export interface SessionRef {
  machineId: string
  ref: string
  conversationId?: string
}

export interface Actor {
  kind: 'person' | 'session' | 'system'
  label?: string
  session?: SessionRef
  harness?: string
}

export interface Author {
  userId: string
  machineId?: string
  actor: Actor
}

export type WireFields = Record<string, unknown>

export interface SetDelta {
  add?: string[]
  remove?: { item: string; rev: number }[]
}

export interface BoardOp {
  op: OpName
  kind: BoardKind
  id: string
  at: string
  actor: Actor
  base?: Record<string, number>
  seenRev?: number
  fields?: WireFields
  sets?: Partial<Record<'labels' | 'blockedBy', SetDelta>>
  leaseMs?: number
  takeover?: boolean
  force?: boolean
}

export interface BoardOpsRequest {
  v: 1
  batchId: string
  clientTime: string
  ops: BoardOp[]
}

export interface FieldValue {
  v: unknown
  rev: number
  at: string
  by: Author
  items?: Record<string, number>
}

export interface Entity {
  kind: BoardKind
  id: string
  rev: number
  createdRev: number
  createdBy: Author
  deleted?: boolean
  deletedBy?: Author
  cascadeOf?: number
  fields: Record<string, FieldValue>
}

export type ResultStatus = 'applied' | 'merged' | 'stale' | 'duplicate' | 'gone' | 'refused'

export interface BoardOpResult {
  index: number
  id: string
  status: ResultStatus
  reason?: string
  field?: string
  lost?: string[]
  entity?: Entity
}

export interface BoardOpsResult {
  rev: number
  results: BoardOpResult[]
  clockSkewMs: number
}

export interface BoardChanges {
  cursor: number
  more: boolean
  entities: Entity[]
}

export interface BoardPerson {
  userId: string
  name: string
}

export const LIMITS = {
  maxOps: 500,
  maxBodyBytes: 1_048_576,
  maxOpBytes: 131_072,
  maxLeaseMs: 86_400_000,
  batchIdempotencyDays: 30,
  restoreDays: 30,
  maxEventDetail: 500,
  maxEventFromTo: 200,
  /** §11.3 event row: the local book keeps its last `MAX_EVENTS` (task-store.ts, pinned equal by a test); the Cloud has the full history. */
  maxLocalEvents: 2000,
} as const

export interface Limits {
  maxOps: number
  maxBodyBytes: number
  maxOpBytes: number
}

export const ID_PATTERNS = {
  entity: /^[a-z]{1,8}-[A-Za-z0-9_-]{4,64}$/,
  status: /^[a-z0-9_]{1,64}$/,
  type: /^[A-Za-z0-9_.-]{1,64}$/,
  sessionLink: /^(reg|hist|native):[A-Za-z0-9_.:-]{1,128}$/,
} as const

export const SET_FIELDS = ['labels', 'blockedBy'] as const

/** §2.1: names that never travel, at any depth. */
export const CONTENT_FIELDS: readonly string[] = [
  'ownerRequest', 'stagedSession', 'prompt', 'cwd', 'path', 'deliveries', 'mutedSessions', 'conversation', 'turns',
  'overdueNotice', 'restoredBy', 'repoFromSession',
]

export const PROTECTED_STATUSES: readonly string[] = ['todo', 'in_progress', 'blocked', 'done']

/** `GET /v1/machine/board` (§3.1). */
export interface BoardState {
  workspaceId: string
  personal: boolean
  rev: number
  forgottenThrough?: number
  /** `null` = not chosen yet in the browser: the machine waits (§6.1). */
  adoption: 'merge' | 'fresh' | null
  permissions: string[]
  people: BoardPerson[]
  limits?: Partial<{
    maxOps: number; maxBodyBytes: number; maxOpBytes: number; maxPageSize: number; maxLeaseMs: number; pullIntervalS: number; restoreDays: number
  }>
}
