/**
 * browserFocus.ts — "put this session's browser in front" (NAVEGADOR.PAINEL-DIREITO).
 *
 * The conversation knows the agent is browsing; the page owns the panels. This is the one line between them: a
 * request (`auto` = the agent started browsing, `click` = the person tapped the chat card) and the handlers of
 * whoever can show it. The last request per session is remembered so the panel opens on the AGENT's browser
 * even before the status poll has seen it.
 */
import { useSyncExternalStore } from 'react'

export type BrowserFocusReason = 'auto' | 'click'
/** True = "shown"; false = not mine (another session, or a surface that cannot show it). */
export type BrowserFocusHandler = (sessionId: string, reason: BrowserFocusReason) => boolean

const handlers = new Set<BrowserFocusHandler>()
const asked = new Map<string, number>()
const subs = new Set<() => void>()
let seq = 0

export function registerBrowserFocusHandler(h: BrowserFocusHandler): () => void {
  handlers.add(h)
  return () => { handlers.delete(h) }
}

export function requestBrowserFocus(sessionId: string, reason: BrowserFocusReason): boolean {
  asked.set(sessionId, ++seq)
  for (const s of subs) s()
  for (const h of handlers) if (h(sessionId, reason)) return true
  return false
}

const subscribe = (fn: () => void) => { subs.add(fn); return () => { subs.delete(fn) } }

/** A number that grows with each request for this session; 0 = never asked. */
export function useBrowserFocusNonce(sessionId: string | null): number {
  const get = () => (sessionId ? asked.get(sessionId) ?? 0 : 0)
  return useSyncExternalStore(subscribe, get, get)
}

/** Tests only. */
export function resetBrowserFocus(): void { handlers.clear(); asked.clear(); seq = 0 }
