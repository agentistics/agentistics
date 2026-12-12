/**
 * COFRE.M3 (docs/plans/2026-12-07-cofre-org-workspaces.md §6, §14 "Fora da página"): an agent ASKS for vault
 * references; only the person grants them. An agent may name what it needs (`vault://x`, `vault://ws.x`,
 * `vault://org.x`) through the vault MCP tool; the request waits here, in memory, until the person grants it from
 * the "an agent wants to use a secret" card (personal keys on this computer, organization/workspace keys under the
 * account's step-up in the Cloud) or it expires. A request grants NOTHING by itself and holds no value: references
 * as typed, the verified session id and a short reason.
 */

/** One pending ask. `sessionId` is the VERIFIED managed id of the asking session (the same id a grant binds). */
export interface GrantRequest { id: string; sessionId: string; refs: string[]; reason: string; at: number }

/** How long an unanswered ask stays on the card. */
export const GRANT_REQUEST_TTL_MS = 15 * 60_000
/** At most this many asks wait at once (oldest dropped): a looping agent cannot bury the card. */
export const GRANT_REQUEST_CAP = 20
/** A reference as an agent writes it: the vault's own reference form (personal, `me.`, `ws.`, `org.`). */
const REF = /^vault:\/\/[A-Za-z0-9_.-]{1,120}$/

let _requests: GrantRequest[] = []
let _now: () => number = () => Date.now()

/** Printable, one line, short: a reason is shown to a person and must not carry layout or a hidden direction. */
export function cleanReason(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200)
}

const live = () => { const t = _now(); _requests = _requests.filter(r => t - r.at < GRANT_REQUEST_TTL_MS); return _requests }

/** Record an ask. A second ask of the same session REPLACES its first (one card per session). */
export function requestGrant(sessionId: string, refs: readonly unknown[], reason: unknown): { ok: true; request: GrantRequest } | { ok: false } {
  const clean = [...new Set(refs.filter((r): r is string => typeof r === 'string' && REF.test(r)))].slice(0, 20)
  if (!sessionId || clean.length === 0 || clean.length !== new Set(refs).size) return { ok: false }
  const request: GrantRequest = { id: `vgq_${crypto.randomUUID().replaceAll('-', '').slice(0, 24)}`, sessionId, refs: clean, reason: cleanReason(reason), at: _now() }
  _requests = [...live().filter(r => r.sessionId !== sessionId), request].slice(-GRANT_REQUEST_CAP)
  return { ok: true, request }
}

export function pendingGrantRequests(): GrantRequest[] { return live().map(r => ({ ...r, refs: [...r.refs] })) }

/** The person answered (granted from the card, or dismissed it): the ask leaves the card. */
export function settleGrantRequest(id: string): boolean {
  const before = live().length
  _requests = _requests.filter(r => r.id !== id)
  return _requests.length !== before
}

/** Test seam only. */
export function __resetGrantRequestsForTests(now?: () => number): void { _requests = []; _now = now ?? (() => Date.now()) }
