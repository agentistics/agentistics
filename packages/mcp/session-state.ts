/**
 * session-state.ts — PURE: the `state` filter of `agentistics_sessions` (SESSOES.FILTRO-STATUS).
 *
 * The live state is the one the sessions list's ICON shows, read through `@agentistics/core`'s
 * `rowLineStatusKind` over the fleet rows — the same mapping the list's "Status" filter uses, never a
 * second reading. A stored session with no live row has no live state and never matches a filter.
 */
import { rowLineStatusKind, type LineStatusKind, type LineStatusRow } from '@agentistics/core'

/** conversation id (and managed id) -> the icon kind, from a `/api/fleet` payload. Total. */
export function liveStateIndex(payload: unknown): Map<string, LineStatusKind> {
  const out = new Map<string, LineStatusKind>()
  const rows = payload && typeof payload === 'object' && Array.isArray((payload as { rows?: unknown }).rows)
    ? (payload as { rows: unknown[] }).rows : []
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue
    const r = raw as LineStatusRow & { id?: unknown; conversationId?: unknown }
    if (typeof r.state !== 'string') continue
    const kind = rowLineStatusKind(r)
    if (typeof r.id === 'string') out.set(r.id, kind)
    if (typeof r.conversationId === 'string') out.set(r.conversationId, kind)
  }
  return out
}

/** The index behind the `state` filter. A fleet that cannot be read THROWS: an empty index would
 *  answer `[]`, which reads as "no session is in that state". */
export async function fetchLiveStates(fetchFleet: () => Promise<unknown>): Promise<Map<string, LineStatusKind>> {
  const unavailable = (why: string) => new Error(
    `state filter unavailable: the live fleet (/api/fleet) could not be read, so no session's live state is known. Retry, or ask without \`state\`. ${why}`)
  let payload: unknown
  try { payload = await fetchFleet() } catch (err) {
    throw unavailable(err instanceof Error ? err.message : String(err))
  }
  if (!payload || typeof payload !== 'object' || !Array.isArray((payload as { rows?: unknown }).rows)) {
    throw unavailable('The answer carried no session rows.')
  }
  return liveStateIndex(payload)
}

export function sessionsInState<T extends { session_id?: string }>(
  sessions: readonly T[], index: ReadonlyMap<string, LineStatusKind>, kinds: readonly LineStatusKind[],
): T[] {
  if (kinds.length === 0) return [...sessions]
  return sessions.filter(s => {
    const k = s.session_id ? index.get(s.session_id) : undefined
    return k !== undefined && kinds.includes(k)
  })
}
