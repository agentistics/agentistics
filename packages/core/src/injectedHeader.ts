/**
 * injectedHeader.ts — PURE: the `[from agentistics · <kind>]` / `[from session <id> · <kind>]` header
 * every message agentistics (or another session) types into a conversation opens with. One parser for
 * both the chat (web) and the hand-off relay (server). The header records transport provenance;
 * renderers treat the `surface` kind as the person's submitted text and other kinds as system events.
 *
 * The harness may wrap a typed-in block as `<pasted_content id="…">…</pasted_content id="…">`; ONE
 * wrapper spanning the whole message is unwrapped before matching.
 */
export interface InjectedHeader {
  origin: 'agentistics' | 'session' | 'flow'
  /** The flow's name for `from flow <name>` headers (a nudge a flow typed, never the person). */
  flow?: string
  /** The sending session's id (or short id) for `from session` headers. */
  sender?: string
  /** The header's kind word, verbatim (`handback`, `relay`, `whatever-comes-next`). */
  kind: string
  /** Everything after the header line. */
  body: string
}

/** A turn agentistics types by itself: the header makes every reader treat it as the system's, never the person's. */
export function systemTurn(kind: string, body: string): string {
  return `[from agentistics · ${kind}]\n${body}`
}

// A flow name may carry accents (`custódia`): an ASCII-only class left that notice reading as the person's.
const HEADER = /^\s*\[from (agentistics|session ([^\s\]·]+)|flow ([\p{L}\p{N}-]+)) · ([^\]\r\n]+?)\]\s*(?:\r?\n|$)/u
const PASTED = /^\s*<pasted_content id="([^"]+)">[ \t]*\r?\n([\s\S]*?)(?:\r?\n)?<\/pasted_content id="\1">\s*$/

/** The text inside ONE wrapper spanning the whole message, else the text unchanged. */
export function unwrapPasted(text: string): string {
  const m = PASTED.exec(text)
  return m ? m[2]! : text
}

/** Every whole-message wrapper, peeled one by one (a relay can nest them). */
export function unwrapAllPasted(raw: string): string {
  let text = raw
  while (unwrapPasted(text) !== text) text = unwrapPasted(text)
  return text
}

export function parseInjectedHeader(raw: string): InjectedHeader | null {
  const text = unwrapAllPasted(raw)
  const m = HEADER.exec(text)
  if (!m) return null
  return {
    origin: m[1] === 'agentistics' ? 'agentistics' : m[3] ? 'flow' : 'session',
    ...(m[2] ? { sender: m[2] } : {}),
    ...(m[3] ? { flow: m[3] } : {}),
    kind: m[4]!.trim(),
    body: text.slice(m[0].length).replace(/<\/?pasted_content(?:\s+id="[^"]*")?\s*>/gi, '').trim(),
  }
}
