/** §5.3/§5.4 pull: pages in ascending rev, 410 → full snapshot with prune, and the §11.4 / §4.2 follow-ups. */
import { takeEntity, trashLocal } from './apply'
import { listRecords } from './book'
import type { ClientContext } from './context'
import { localId, wireId } from './ids'
import { keyOf, type SyncState } from './local'
import { editEntity, pendingOps, writtenBy } from './outbox'
import { BOARD_KINDS, type BoardChanges, type BoardKind, type Entity } from './wire'

const PARENT_FIRST: readonly BoardKind[] = ['status', 'type', 'task', 'subtask']
const rank = (k: BoardKind): number => {
  const i = PARENT_FIRST.indexOf(k)
  return i < 0 ? PARENT_FIRST.length : i
}

/** One pull round. Kept in memory: an interrupted full snapshot simply starts again. */
export interface PullRound {
  full: boolean
  /** Next request's cursor. */
  cursor: number
  seen: Set<string>
  /** Full snapshots taken since the last successful incremental page (loop guard). */
  snapshots: number
}

export const startPull = (state: SyncState, full = false): PullRound => ({
  full, cursor: full ? 0 : state.side.cursor, seen: new Set(), snapshots: full ? 1 : 0,
})

export const pullQuery = (round: PullRound): { cursor: number; full?: 1 } => ({ cursor: round.cursor, ...(round.full ? { full: 1 as const } : {}) })

/**
 * 410 `cursor_expired`: take the full snapshot. The guard stops a server that keeps answering 410 (it must not for
 * `full=1`, nor for `cursor=0`) instead of looping.
 */
export function onCursorExpired(state: SyncState, round: PullRound, forgottenThrough: number): 'snapshot' | 'stop' {
  state.side.forgottenThrough = Math.max(forgottenThrough, state.side.forgottenThrough ?? 0)
  if (round.full || round.snapshots >= 2) return 'stop'
  round.full = true
  round.cursor = 0
  round.seen = new Set()
  round.snapshots++
  return 'snapshot'
}

/**
 * 400 `invalid_cursor` (§14.2): a cursor above the board's `rev` (a restored server). Same full snapshot as a 410, and the local
 * `forgottenThrough` is NOT kept: it described the server before the restore, and a floor above the restored `rev` would make
 * the next ordinary pull invalid again, every cycle. The server's own value (from `GET /v1/machine/board`) takes its place.
 */
export function onInvalidCursor(state: SyncState, round: PullRound, serverForgottenThrough: number): 'snapshot' | 'stop' {
  if (round.full || round.snapshots >= 2) return 'stop'
  if (serverForgottenThrough > 0) state.side.forgottenThrough = serverForgottenThrough
  else delete state.side.forgottenThrough
  round.full = true
  round.cursor = 0
  round.seen = new Set()
  round.snapshots++
  return 'snapshot'
}

export interface PageResult {
  more: boolean
  /** Local task ids whose children changed. */
  touchedTasks: string[]
  /** Local entities moved to the trash by the snapshot prune. */
  pruned: string[]
}

export function applyPage(ctx: ClientContext, state: SyncState, round: PullRound, page: BoardChanges, now: string): PageResult {
  const touched = new Set<string>()
  const entities: Entity[] = [...state.side.orphans, ...page.entities]
    .filter((e) => (BOARD_KINDS as readonly string[]).includes(e.kind))
    .sort((a, b) => rank(a.kind) - rank(b.kind) || a.rev - b.rev)
  const pending = pendingOps(state)
  for (const entity of entities) {
    const skip = new Set<string>()
    let deletedLocally = false
    for (const { op } of pending) {
      if (op.kind !== entity.kind || op.id !== entity.id) continue
      if (op.op === 'delete') deletedLocally = true
      for (const f of writtenBy(op)) skip.add(f)
    }
    takeEntity(ctx, state, entity, { skip, deletedLocally, at: now })
    round.seen.add(keyOf(entity.kind, entity.id))
    const taskRef = entity.kind === 'task' ? entity.id : (entity.fields.taskId?.v as string | undefined)
    if (taskRef) touched.add(localId(state, taskRef))
  }
  round.cursor = page.cursor
  const out: PageResult = { more: page.more, touchedTasks: [], pruned: [] }
  // a full snapshot moves the real cursor only at its end: a restart must not resume incrementally over a half board
  if (!round.full) state.side.cursor = page.cursor
  if (!page.more) {
    if (round.full) {
      out.pruned = prune(state, round.seen, now)
      // The snapshot saw everything live, so nothing below `forgottenThrough` is missing. Without this, a board whose
      // highest live rev is under `forgottenThrough` would answer 410 forever.
      state.side.cursor = Math.max(page.cursor, state.side.forgottenThrough ?? 0)
      round.cursor = state.side.cursor
      round.full = false
    } else round.snapshots = 0
  }
  out.touchedTasks = [...touched]
  return out
}

/** §5.4: after a full snapshot, what is not in it (and has nothing waiting) goes to the local trash. */
function prune(state: SyncState, seen: ReadonlySet<string>, now: string): string[] {
  const keep = new Set<string>(seen)
  for (const { op } of pendingOps(state)) keep.add(keyOf(op.kind, op.id))
  for (const n of state.side.notSent) keep.add(keyOf(n.kind, n.id))
  const out: string[] = []
  // references that live only in the sidecar (other machines' session links, orphans) are pruned the same way
  for (const key of Object.keys(state.side.remote.sessionRefs)) {
    if (keep.has(key)) continue
    delete state.side.remote.sessionRefs[key]
    delete state.side.fields[key]
    out.push(key)
  }
  state.side.orphans = state.side.orphans.filter((o) => keep.has(keyOf(o.kind, o.id)))
  for (const kind of BOARD_KINDS) {
    for (const { data } of listRecords(state.book, kind)) {
      const key = keyOf(kind, wireId(state, data.id))
      if (keep.has(key) || !listRecords(state.book, kind).some((r) => r.data.id === data.id)) continue
      // never had a rev: a local-only record (not yet queued), not something the board forgot
      if (!state.side.fields[key]) continue
      trashLocal(state, kind, data.id, now, `prune:${key}`)
      out.push(key)
    }
  }
  return out
}

/**
 * §11.4: after a pull, a parent whose every top-level subtask is done advances to `done` (two offline machines closing one
 * subtask each). The write is an ordinary op.
 */
export function autoAdvance(ctx: ClientContext, state: SyncState, taskIds: readonly string[], now: string): string[] {
  const advanced: string[] = []
  for (const id of taskIds) {
    const task = state.book.tasks.find((t) => t.id === id)
    if (!task || task.status === 'done' || task.status === 'abandoned') continue
    const top = state.book.subtasks.filter((s) => s.taskId === id && !s.parentGroupId)
    if (!top.length || top.some((s) => s.status !== 'done')) continue
    editEntity(ctx, state, 'task', id, (t) => {
      t.status = 'done'
      t.deliveredAt = now
      delete t.blockedReason
    }, { system: 'flow' }, now)
    advanced.push(id)
  }
  return advanced
}

/**
 * §4.2: two offline machines may mint the same `AC-n`. The machine that CREATED the one with the higher `createdRev`
 * renumbers it (an ordinary patch); nobody else touches it.
 */
export function renumberCriteria(ctx: ClientContext, state: SyncState, taskIds: readonly string[], now: string): { id: string; key: string }[] {
  const out: { id: string; key: string }[] = []
  for (const taskId of taskIds) {
    const mine = () => listRecords(state.book, 'criterion').filter((r) => r.taskId === taskId)
    const created = (id: string) => state.side.created[keyOf('criterion', wireId(state, id))]
    const byKey = new Map<string, string[]>()
    for (const r of mine()) {
      const key = r.data.key as string
      byKey.set(key, [...(byKey.get(key) ?? []), r.data.id])
    }
    for (const ids of byKey.values()) {
      if (ids.length < 2 || ids.some((i) => !created(i))) continue
      const [, ...later] = [...ids].sort((a, b) => created(a)!.rev - created(b)!.rev)
      for (const id of later) {
        if (!created(id)!.ours) continue
        const used = mine().map((r) => Number(/^AC-(\d+)$/.exec(r.data.key as string)?.[1] ?? 0))
        const key = `AC-${Math.max(0, ...used) + 1}`
        editEntity(ctx, state, 'criterion', id, (c) => { c.key = key }, { system: 'flow' }, now)
        out.push({ id, key })
      }
    }
  }
  return out
}

