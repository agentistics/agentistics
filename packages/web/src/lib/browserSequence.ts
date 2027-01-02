/**
 * browserSequence.ts — PURE: how a conversation's browser calls become the ONE compact card per sequence
 * (NAVEGADOR.PAINEL-DIREITO). The browser itself lives in the right-hand panel; the chat only says so.
 *
 * A SEQUENCE is a run of browser calls: narration between clicks does not end it, a call to any other tool or a
 * message from the person does. Consecutive steps are therefore one card that updates, never one per click.
 */
import { isOwnBrowserToolName } from '@agentistics/core'

export interface SequenceTurn {
  role?: string
  text?: string
  at?: string
  tools?: ReadonlyArray<{ name: string; detail?: string; ref?: string }>
}

export interface BrowserSequence {
  /** Index of the turn holding the sequence's first browser call. */
  start: number
  /** Identity that survives older history being loaded in front (indices move, this does not). */
  key: string
  count: number
  /** The last address a call named (a navigate), when one did. */
  url: string | null
}

const URL_IN = /\bhttps?:\/\/[^\s"'<>)\]}]+/i

export function browserSequences(turns: readonly SequenceTurn[]): BrowserSequence[] {
  const out: BrowserSequence[] = []
  let open: BrowserSequence | null = null
  for (let i = 0; i < turns.length; i++) {
    const t = turns[i]!
    if (t.role === 'user' && (t.text ?? '').trim() !== '') open = null
    for (const call of t.tools ?? []) {
      if (!isOwnBrowserToolName(call.name)) { open = null; continue }
      if (!open) {
        open = { start: i, key: call.ref ?? t.at ?? String(i), count: 0, url: null }
        out.push(open)
      }
      open.count++
      const url = /navigate|tab_new/.test(call.name) ? call.detail?.match(URL_IN)?.[0] : undefined
      if (url) open.url = url
    }
  }
  return out
}

/** What the card names: the page's title when it has one, else the host of the address. */
export function browserPlaceName(url: string | null | undefined, title?: string | null): string {
  let host = ''
  try { host = url ? new URL(url).host : '' } catch { host = '' }
  const t = (title ?? '').trim()
  if (t && host && t !== host) return `${host} · ${t}`
  return host || t
}
