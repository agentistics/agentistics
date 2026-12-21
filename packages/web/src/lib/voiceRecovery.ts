/**
 * voiceRecovery.ts — PURE: which kept recordings need an offer because their session cannot take
 * them any more, and who took over.
 *
 * A draft whose session is simply listed (running or closed and reopenable) needs nothing: its own
 * composer shows it. One whose session is GONE, or stopped having handed over, is offered — to the
 * successor the registry named, or as a download. Nothing here deletes anything.
 */

import type { VoiceDraft } from './voiceStore'

/** Restoring a draft can precede the saved language; translate only when the notice is read. */
export function voiceRecoveredNotification(draft: Pick<VoiceDraft, 'durationMs' | 'sessionId'>) {
  return {
    type: 'info' as const,
    code: 'voice.recovered',
    meta: { localAction: true, id: draft.sessionId, durationMs: draft.durationMs },
  }
}

export interface RecoveryRow {
  id: string
  conversationId?: string
  state?: string
  handoffTo?: string
}

export interface RecoveryOffer<R extends RecoveryRow> {
  draft: VoiceDraft
  successor?: R
  /** No row names the session at all. */
  gone: boolean
}

const STOPPED = new Set(['exited', 'lost', 'closed'])

/** The rows that are this draft's session: by row id or by conversation. */
function rowsOf<R extends RecoveryRow>(draft: Pick<VoiceDraft, 'origin' | 'sessionId'>, rows: readonly R[]): R[] {
  const conv = draft.origin.startsWith('conv:') ? draft.origin.slice('conv:'.length) : undefined
  return rows.filter(r => r.id === draft.sessionId || (conv !== undefined && (r.conversationId === conv || r.id === `closed:${conv}`)))
}

export function planRecovery<R extends RecoveryRow>(drafts: readonly VoiceDraft[], rows: readonly R[]): {
  offers: RecoveryOffer<R>[]
  remember: { id: string; successorId: string }[]
} {
  const offers: RecoveryOffer<R>[] = []
  const remember: { id: string; successorId: string }[] = []
  for (const draft of drafts) {
    const own = rowsOf(draft, rows)
    const named = own.find(r => r.handoffTo)?.handoffTo
    if (named && named !== draft.successorId) remember.push({ id: draft.id, successorId: named })
    const gone = own.length === 0
    const successorId = named ?? draft.successorId
    const successor = successorId ? rows.find(r => r.id === successorId) : undefined
    const handedOver = !gone && successor !== undefined && own.every(r => STOPPED.has(r.state ?? ''))
    if (gone || handedOver) offers.push({ draft, ...(successor ? { successor } : {}), gone })
  }
  return { offers, remember }
}
