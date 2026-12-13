/** §1.1 / §11.3: local ⇄ wire ids. The map only holds ids that differ; unknown ids travel as they are. */
import { sha256Hex } from './sha256'
import type { ClientContext } from './context'
import type { SyncState } from './local'
import { ID_PATTERNS } from './wire'

/** §1.1 (0.2.1): derived from the LOCAL id (= `legacyTaskId(original name)`), so a rename before adoption changes nothing. */
export const legacyWireId = (userId: string, localId: string): string => `legacy-${sha256Hex(`${userId}\n${localId}`).slice(0, 10)}`

/** The app's `legacyTaskId(name)` (name → local id). */
export const legacyLocalId = (name: string): string => `legacy-${sha256Hex(name).slice(0, 10)}`

export const regLinkId = (originMachineId: string, ref: string): string =>
  `reg:${sha256Hex(`${originMachineId}\n${ref}`).slice(0, 20)}`

export const histRef = (conversationId: string): string =>
  conversationId.length <= 64 ? conversationId : sha256Hex(conversationId).slice(0, 32)

export const wireId = (state: SyncState, local: string): string => state.side.idMap[local] ?? local

export function localId(state: SyncState, wire: string): string {
  for (const [local, w] of Object.entries(state.side.idMap)) if (w === wire) return local
  return wire
}

function slug(id: string): string {
  const base = id.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48) || 'x'
  return `${base}_${sha256Hex(id).slice(0, 8)}`
}

/**
 * §6.2 step 3 (computed BEFORE the pull): legacy- tasks per person in a team workspace, and status/type ids outside their
 * pattern aliased. The legacy wire id comes from the local id, never from the (renamable) title.
 */
export function computeIdMap(state: SyncState, ctx: Pick<ClientContext, 'personal' | 'userId'>): void {
  const map = state.side.idMap
  if (!ctx.personal) {
    for (const t of state.book.tasks) {
      if (t.id.startsWith('legacy-') && !map[t.id]) map[t.id] = legacyWireId(ctx.userId, t.id)
    }
  }
  for (const s of state.book.statuses) if (!ID_PATTERNS.status.test(s.id) && !map[s.id]) map[s.id] = slug(s.id)
  for (const t of state.book.types) if (!ID_PATTERNS.type.test(t.id) && !map[t.id]) map[t.id] = slug(t.id)
}
