/**
 * §4 / §2.1: the wire op a local write becomes. Phase 1 (M2) builds the op and proves what is in it; the outbox that
 * queues, coalesces and sends it is phase 2 (M4) and builds on `createOp` / `assertSendable`.
 */
import { getRecord } from './book'
import type { ClientContext } from './context'
import { legacyLocalId, regLinkId, wireId } from './ids'
import { keyOf, type RegistryRow, type SyncState } from './local'
import { actorOf, projectRecord, registryLink, type ActorHint } from './project'
import { CONTENT_FIELDS, type BoardKind, type BoardOp } from './wire'

/** §2.1: the full dotted path (from the op root) of the first key named in `CONTENT_FIELDS`, at any depth; `null` when clean. */
export function refusedPath(value: unknown, path = ''): string | null {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const hit = refusedPath(value[i], `${path}[${i}]`)
      if (hit) return hit
    }
    return null
  }
  if (!value || typeof value !== 'object') return null
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const here = path ? `${path}.${key}` : key
    if (CONTENT_FIELDS.includes(key)) return here
    const hit = refusedPath(child, here)
    if (hit) return hit
  }
  return null
}

/** A conforming client MUST NOT send a refused name (the Cloud would refuse the op): throw before it can be queued. */
export function assertSendable(op: BoardOp): BoardOp {
  const hit = refusedPath(op)
  if (hit) throw new Error(`board-sync: refused field name in op ${op.kind}:${op.id}: ${hit}`)
  return op
}

/**
 * §11.3 `reg:` link of a fleet registry row (N9: a row that merely VANISHES changes nothing on the wire; only an explicit
 * detach is a `delete`, and that op is the outbox's, phase 2). `create` when the board has no link yet, else the patch fields
 * with their captured base. `null` when the row names no task of this book.
 */
export function registryOp(ctx: ClientContext, state: SyncState, row: RegistryRow, by: ActorHint, at: string): BoardOp | null {
  const fields = registryLink(ctx, state, row, legacyLocalId)
  if (!fields) return null
  const id = regLinkId(state.side.originMachineId, row.id)
  const known = state.side.fields[keyOf('sessionLink', id)]
  const actor = actorOf(ctx, by)
  if (!known) return assertSendable({ op: 'create', kind: 'sessionLink', id, at, actor, fields })
  const base = Object.fromEntries(Object.keys(fields).map(f => [f, known[f] ?? 0]))
  return assertSendable({ op: 'patch', kind: 'sessionLink', id, at, actor, base, fields })
}

/**
 * The `create` of a local entity (the `append` of an event) with its fields projected (§11.3), its actor classified (§2.3) and
 * the time the edit was made. `null` when the entity is not in the book.
 */
export function createOp(ctx: ClientContext, state: SyncState, kind: BoardKind, lid: string, by: ActorHint, at: string): BoardOp | null {
  const rec = getRecord(state.book, kind, lid)
  if (!rec) return null
  return assertSendable({
    op: kind === 'event' ? 'append' : 'create', kind, id: wireId(state, lid), at, actor: actorOf(ctx, by),
    fields: projectRecord(ctx, state, kind, rec),
  })
}
