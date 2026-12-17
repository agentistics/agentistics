/**
 * promptOrigin.ts — PURE: whose words a session's FIRST prompt were.
 *
 * `agentop session <harness> -p "<text>"` run by a VERIFIED agentop session (a leader's `--handoff`, a
 * worker brief) types text the owner never wrote. The transcript carries it under the user's role, so
 * the chat drew it as the owner's bubble. The text the model receives must not change (no new header:
 * it would change the model's behaviour and the pinned argv), so the SERVER records, on the session's
 * own registry row, that the first prompt came from the parent session — its id, the kind, and a
 * normalised prefix of the text to match it against the transcript. The web turns that first turn into
 * a system card. Works for every harness: the record is the server's, not the transcript's.
 *
 * Only a verified parent produces an origin: a session the owner opens carries none, and an owner
 * typing the same words later is never the first turn, so it stays the owner's bubble.
 */

import { unwrapAllPasted } from './injectedHeader'

export type PromptOriginKind = 'handoff' | 'brief'

export interface PromptOrigin {
  /** The managed id of the session that opened this one. */
  from: string
  kind: PromptOriginKind
  /** Normalised leading text of the prompt (whitespace collapsed), to recognise the turn. */
  prefix: string
}

const PREFIX_CHARS = 160

/** Whitespace collapsed and trimmed — the same reading on both sides of the match. */
export function normalizePromptText(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** What a spawn records about its first prompt; `undefined` when nobody verified opened it or no prompt was given. */
export function promptOriginOf(a: {
  prompt?: string | undefined
  parentSessionId?: string | undefined
  /** The parent was PROVEN (pane ancestry or identity key) — an asserted id is never enough. */
  verified: boolean
  handoff?: boolean | undefined
}): PromptOrigin | undefined {
  if (!a.verified || !a.parentSessionId || !a.prompt) return undefined
  const prefix = normalizePromptText(a.prompt).slice(0, PREFIX_CHARS)
  if (!prefix) return undefined
  return { from: a.parentSessionId, kind: a.handoff ? 'handoff' : 'brief', prefix }
}

/** A recorded prefix shorter than this is the WHOLE (short) prompt: it must equal the turn, not just open it. */
export const MIN_OPENING_PREFIX = 24

/** The `<agentistics-context>` block a harness (first-message context) prepends to the prompt. */
const CONTEXT_BLOCK = /^\s*<agentistics-context>[\s\S]*?<\/agentistics-context>\s*/

/**
 * Does this user turn OPEN with the recorded first prompt? Only a leading `<agentistics-context>` block and
 * `<pasted_content>` wrappers are ignored, then the normalised turn must START with the prefix — never a loose
 * `includes`: with a short prompt ("continue") and a failed delivery (kimi/copilot type the prompt in), the
 * owner's own first message merely containing the word would otherwise become "Brief from X". A prompt too short
 * to be told from ordinary speech (< `MIN_OPENING_PREFIX`) must equal the whole turn.
 */
export function promptOriginMatches(origin: PromptOrigin | undefined, turnText: string): boolean {
  if (!origin?.prefix) return false
  const body = normalizePromptText(unwrapAllPasted(turnText).replace(CONTEXT_BLOCK, ''))
  return origin.prefix.length < MIN_OPENING_PREFIX ? body === origin.prefix : body.startsWith(origin.prefix)
}

/** Registry-row shape check: only the closed shape survives a read. */
export function sanitizePromptOrigin(v: unknown): PromptOrigin | undefined {
  if (!v || typeof v !== 'object') return undefined
  const o = v as Record<string, unknown>
  if (typeof o.from !== 'string' || !o.from || typeof o.prefix !== 'string' || !o.prefix) return undefined
  if (o.kind !== 'handoff' && o.kind !== 'brief') return undefined
  return { from: o.from, kind: o.kind, prefix: o.prefix.slice(0, PREFIX_CHARS) }
}

/** Spread into a registry row: the field only when there is an origin. */
export function promptOriginField(o: PromptOrigin | undefined): { promptOrigin?: PromptOrigin } {
  return o ? { promptOrigin: o } : {}
}
