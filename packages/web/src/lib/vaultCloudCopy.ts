/**
 * "Copy to my workspace" (RN.6c): the page's calls to `/api/vault/personal/cloud-copy` and the pure rule that
 * reads each answer while the person decides in the Cloud. The value never reaches the page.
 */
import { vaultGet, vaultPost, type Reply } from './vaultApi'

const P = '/api/vault/personal/cloud-copy'

/** The contract: ask every 3 s or more. */
export const COPY_POLL_MS = 3_000
export const COPY_POLL_MAX_MS = 30_000

export type CopyPhase = 'waiting_value' | 'waiting_person' | 'copied' | 'canceled' | 'refused' | 'expired'
export type CopyStarted = { intentId: string; exp: string; link: string }
export type CopyStateReply = Reply<{ state: CopyPhase; exp: string; ref?: string }>

export const copyAvailable = () => vaultGet<{ available: boolean }>(P)
export const startCopy = (id: string, provider: string | undefined, code?: string, gestureToken?: string) =>
  vaultPost<CopyStarted>(P, { id, ...(provider ? { provider } : {}), ...(code ? { code } : {}), ...(gestureToken ? { gestureToken } : {}) })
export const readCopy = (intentId: string): Promise<CopyStateReply> => vaultGet<{ state: CopyPhase; exp: string; ref?: string }>(`${P}?id=${encodeURIComponent(intentId)}`)

export interface CopyStep {
  /** `error` = the reply's own sentence stands (none: the deadline itself is unreadable). */
  phase: CopyPhase | 'error'
  ref?: string
  sentence?: string
  /** Ask again after this long; null = over. */
  again: number | null
}

const ENDED: readonly CopyPhase[] = ['copied', 'canceled', 'refused', 'expired']
/** Answers that may be different later: asked again, ever more slowly, until the request's own deadline. */
const LATER = new Set(['rate', 'unreachable', 'failed', 'vault_unavailable', 'network'])

/** PURE. What one answer means, `delay` being the wait that preceded it. */
export function copyStep(r: CopyStateReply, o: { exp: string; now: number; delay: number; last: CopyPhase }): CopyStep {
  const at = Date.parse(o.exp)
  // A deadline nobody can read would be polled for ever.
  if (!Number.isFinite(at)) return { phase: 'error', again: null }
  const past = o.now > at
  if (r.ok) {
    if (ENDED.includes(r.state)) return { phase: r.state, ...(r.ref ? { ref: r.ref } : {}), again: null }
    return past ? { phase: 'expired', again: null } : { phase: r.state, again: COPY_POLL_MS }
  }
  // Forgotten soon after it expires: a 404 past the deadline is "expired".
  if (past) return { phase: 'expired', again: null }
  if (LATER.has(r.code)) return { phase: o.last, again: Math.min(Math.max(o.delay * 2, COPY_POLL_MS), COPY_POLL_MAX_MS) }
  return { phase: 'error', sentence: r.sentence, again: null }
}
