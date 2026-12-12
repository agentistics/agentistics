/**
 * Local capture (05-board-sync §11, M8): the book is written by EVERY local door (the web app, the MCP, the CLI, the engine), none
 * of which knows the outbox. So the sync does not hook the doors; it DIFFS the book against what each entity projected to at the
 * last sync step (the sidecar's `shadow`) and queues the difference as ordinary ops — `create` for a new entity, one coalesced
 * `patch` for a changed one, `delete` for a vanished one. Writes the sync itself made (a pull, a result) are folded into the
 * shadow in the SAME transaction (`refreshShadow`), so they never echo back.
 *
 * PURE: it edits the `SyncState` it is handed (the loop's transaction) and nothing else.
 */
import { listRecords } from './book'
import type { ClientContext } from './context'
import { wireId } from './ids'
import { keyOf, type SyncState } from './local'
import { captureEdit, ensureMarks, pendingOps, queueCreate, queueDeleteGone } from './outbox'
import { projectRecord } from './project'
import { BOARD_KINDS, type BoardKind, type WireFields } from './wire'

/** More than this many vanished entities AND more than half of the shadow: an empty or quarantined book, not a person deleting. */
const BULK_DELETE_FLOOR = 20

export interface CaptureReport {
  created: number
  edited: number
  deleted: number
  /** Vanished entities NOT sent because the removal looks like a lost book. */
  held: number
}

const stable = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)))
  : x))

/** Everything the book holds, as the wire fields it projects to now. */
export function snapshotBook(ctx: ClientContext, state: SyncState): Record<string, WireFields> {
  ensureMarks(ctx, state)
  const out: Record<string, WireFields> = {}
  for (const kind of BOARD_KINDS) for (const rec of listRecords(state.book, kind)) out[`${kind}:${rec.data.id}`] = projectRecord(ctx, state, kind, rec)
  return out
}

/** The sync wrote the book (a pull, a result): what it left IS the shadow, so the next capture sees only a person's own edits. */
export function refreshShadow(ctx: ClientContext, state: SyncState): void {
  state.side.shadow = snapshotBook(ctx, state)
}

const queuedKey = (state: SyncState): Set<string> => new Set(pendingOps(state).map(p => keyOf(p.op.kind, p.op.id)))

export function captureLocal(ctx: ClientContext, state: SyncState, now: string): CaptureReport {
  const report: CaptureReport = { created: 0, edited: 0, deleted: 0, held: 0 }
  const shadow = (state.side.shadow ??= {})
  const current = snapshotBook(ctx, state)
  const queued = queuedKey(state)
  const known = (kind: BoardKind, lid: string): boolean => state.side.fields[keyOf(kind, wireId(state, lid))] !== undefined || queued.has(keyOf(kind, wireId(state, lid)))

  for (const kind of BOARD_KINDS) {
    for (const rec of listRecords(state.book, kind)) {
      const lid = rec.data.id
      const key = `${kind}:${lid}`
      const by = state.book.boardActors?.[key] ?? { author: String(rec.data.author ?? rec.data.openedBy ?? rec.data.actor ?? '') }
      const before = shadow[key]
      const at = (rec.data.updatedAt ?? rec.data.createdAt ?? rec.data.at ?? now) as string
      if (before === undefined) {
        // not in the shadow: new here — unless the board already has it (a pull that landed between two captures)
        if (!known(kind, lid)) { queueCreate(ctx, state, kind, lid, by, at); report.created++ }
      } else if (stable(before) !== stable(current[key])) {
        if (captureEdit(ctx, state, kind, lid, before, by, at)) report.edited++
      }
      shadow[key] = current[key]!
    }
  }

  const gone = Object.keys(shadow).filter(k => current[k] === undefined)
  const bulk = gone.length > BULK_DELETE_FLOOR && gone.length > Object.keys(shadow).length / 2
  if (bulk) {
    report.held = gone.length
    return report
  }
  const goneTasks = new Set(gone.filter(k => k.startsWith('task:')).map(k => wireId(state, k.slice('task:'.length))))
  for (const key of gone) {
    const [kind, ...rest] = key.split(':') as [BoardKind, ...string[]]
    const lid = rest.join(':')
    const parent = shadow[key]?.taskId
    delete shadow[key]
    // a task's children leave with it on the board (§5.4 cascade): one delete is the whole statement
    if (kind !== 'task' && typeof parent === 'string' && goneTasks.has(parent)) continue
    if (!known(kind, lid)) continue
    queueDeleteGone(ctx, state, kind, lid, state.book.boardActors?.[key] ?? { author: '' }, now)
    report.deleted++
  }
  return report
}
