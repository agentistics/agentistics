/**
 * §6 adoption and lifecycle, PURE: what a machine does with its local book when it joins a workspace board (`merge`/`fresh`),
 * comes back to it, or is denied it. The file IO (copying `tasks.json` to `tasks.<wsId>.json`, setting a book aside) lives in
 * the admitted writer (`task-store.ts`); this module only decides and mutates the state it is handed.
 */
import { listRecords } from './book'
import type { ClientContext } from './context'
import { computeIdMap, wireId } from './ids'
import { keyOf, newSidecar, type RegistryRow, type Sidecar, type SyncState } from './local'
import { ensureMarks, queueCreate, queueSessionLink } from './outbox'
import { BOARD_KINDS, type BoardKind } from './wire'

export type AdoptionMode = 'merge' | 'fresh'

/**
 * §6.2 `merge`, steps 1-3, before the first pull: marks derived from the book as it is (so a text that lives only in the
 * local book keeps the provenance it had), the id map computed. The caller then pulls `cursor=0&full=1` and calls
 * {@link queueAdoption}.
 */
export function prepareMerge(ctx: ClientContext, state: SyncState): void {
  ensureMarks(ctx, state)
  computeIdMap(state, ctx)
}

/**
 * Call after {@link prepareMerge} and the full pull. Everything the board does not hold yet (no revision recorded for
 * its key) is queued as a `create`, so an interrupted adoption is simply a non-empty outbox and a later run repeats
 * nothing: an entity that already has a rev, or a create already in the outbox, is skipped. Local tombstones never
 * travel; a vocabulary entry the pull already brought is skipped by its id.
 */
export function queueAdoption(ctx: ClientContext, state: SyncState, registry: readonly RegistryRow[], now: string): number {
  const before = state.side.outbox.length
  const queued = new Set(pendingCreates(state))
  for (const kind of BOARD_KINDS) {
    for (const { data } of listRecords(state.book, kind)) {
      const key = keyOf(kind, wireId(state, data.id))
      if (state.side.fields[key] || queued.has(key)) continue
      const at = (data.updatedAt ?? data.createdAt ?? data.at ?? data.linkedAt ?? now) as string
      const author = (data.author ?? data.openedBy ?? data.actor) as string | undefined
      // no recorded author: a person without label (§2.3, free text is never promoted)
      queueCreate(ctx, state, kind, data.id, state.book.boardActors?.[`${kind}:${data.id}`] ?? { author: author ?? '' }, at)
    }
  }
  for (const row of registry) queueSessionLink(ctx, state, row, { system: 'flow' }, row.linkedAt ?? now)
  return state.side.outbox.length - before
}

function pendingCreates(state: SyncState): string[] {
  const ops = [...(state.side.inflight?.ops ?? []), ...state.side.outbox]
  return ops.filter(p => p.op.op === 'create' || p.op.op === 'append').map(p => keyOf(p.op.kind as BoardKind, p.op.id))
}

/**
 * §6.2 `fresh`: the board starts empty on this machine, so nothing is queued. Re-pairing the SAME workspace keeps the
 * machine identity (`machineIds`, `originMachineId`) so the board still recognises what this machine created before;
 * the cursor and every per-entity revision restart because the local book is empty.
 */
export function freshSidecar(machineId: string, previous?: Pick<Sidecar, 'originMachineId' | 'machineIds'>): Sidecar {
  const side = newSidecar(machineId)
  if (previous) {
    side.originMachineId = previous.originMachineId
    side.machineIds = [...new Set([...previous.machineIds, machineId])]
  }
  return side
}

/**
 * §6.3 `fresh` on a re-pair into the SAME workspace: the book was set aside and starts empty, so every per-entity revision, the
 * cursor and the outbox restart — but the machine identity (`machineIds`, `originMachineId`) is kept. In place, because the
 * sidecar store hands the loop a copy to mutate.
 */
export function resetSidecar(side: Sidecar, machineId: string): void {
  const fresh = freshSidecar(machineId, side)
  for (const k of Object.keys(side)) delete (side as unknown as Record<string, unknown>)[k]
  Object.assign(side, fresh)
}

/** A machine id that left and came back (§6.4): one more entry in `machineIds`, so its old creations stay "ours". */
export function rememberMachine(side: Sidecar, machineId: string): void {
  if (!side.machineIds.includes(machineId)) side.machineIds.push(machineId)
}

/** Which book is the active one, by NAME: the admitted resolver (`task-source.ts`) maps it to a file. `board_denied` (403) sends the machine back to the personal book. */
export type ActiveBook = { book: 'personal' } | { book: 'workspace'; workspaceId: string }

export function activeBook(input: { flowOn: boolean; workspaceId?: string; denied?: boolean; adopted?: boolean }): ActiveBook {
  if (!input.flowOn || !input.workspaceId || input.denied || !input.adopted) return { book: 'personal' }
  return { book: 'workspace', workspaceId: input.workspaceId }
}
