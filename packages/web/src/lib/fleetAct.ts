/**
 * fleetAct.ts — PURE: what a verb's answer means to the browser.
 *
 * `POST /api/fleet/act` answers `{ ok, message }` and, for a verb that CREATED something, the new
 * session's `id`. That id is not decoration: a reopen mints a new row and retires the one it was
 * asked about, so a caller that does not follow it leaves the reader on a dead session with a
 * success message over it.
 *
 * That is what happened. `FleetState['act']` DECLARED `id?: string` in its return and the
 * implementation built `{ ok, message }` — the id was dropped on the floor. TypeScript cannot catch
 * it: the property is optional, and an object that simply lacks an optional property is assignable.
 * The reopen worked every time, spawned the session, and the UI stood still — reported as "nao ta
 * sendo possivel reabrir pela ui sessoes que estao off". Measured: the server answered
 * `{"ok":true,"message":"started ACESSIBILIDADE VINI in the background.","id":"aeb12129c4"}` and the
 * URL never moved.
 *
 * So the parse is a FUNCTION with a test rather than an object literal inside a callback. The rule
 * it exists to hold: **every field the answer carries is carried on**, and a field is dropped only
 * where dropping it is written down.
 */

export interface FleetActResult {
  ok: boolean
  delivery?: 'queued' | 'unconfirmed' | 'confirmed' | 'blocked'
  messageId?: string
  /** Already localized by the machine that ran the verb. Never composed here. */
  message: string
  /** The session a verb CREATED, when it created one. */
  id?: string
  /** EXT.OPEN: the write needs a YES first — `message` is the question. */
  confirm?: boolean
  failure?: 'prompt' | 'ended' | 'unconfirmed'
  /** 1.20 — the update the harness's own version asks for, when that is why it refused. */
  action?: { kind: 'update-harness'; harness: string; need: string } | { kind: 'connect-provider'; harness: string }
  /** A `resume` the memory gate refused: the surface may offer "reopen anyway" (re-sent with `force: true`). */
  memoryBudget?: true
  /** A `kill` refused because the session is in use right now: ask "end anyway?", re-send with `force: true`. */
  held?: true
  /** A refused fork's memory-queue entry: "start anyway" takes it off the queue first, so no twin starts later. */
  queuedId?: string
}

/** The sentence for an answer that carried none — a network error, or a body that is not ours. */
export function actFallbackMessage(lang: 'pt' | 'en'): string {
  return lang === 'pt' ? 'A ação não pôde ser executada.' : 'The action could not be run.'
}

/**
 * Read one `/api/fleet/act` answer.
 *
 * `json` is whatever came back, including `null` for a body that could not be parsed. The id is
 * kept only when it is a non-empty string: an `id` of `null` or `0` from some future version must
 * not become a route this app navigates to.
 */
export function parseActResult(json: unknown, lang: 'pt' | 'en'): FleetActResult {
  const o = (typeof json === 'object' && json !== null ? json : {}) as Record<string, unknown>
  const message = typeof o.message === 'string' && o.message !== ''
    ? o.message
    : actFallbackMessage(lang)
  const id = typeof o.id === 'string' && o.id.trim() !== '' ? o.id : undefined
  const failure = o.failure === 'prompt' || o.failure === 'ended' || o.failure === 'unconfirmed' ? o.failure : undefined
  // 1.20 — what the surface can OFFER next (update the harness whose own version refused this): data, carried on.
  const act = typeof o.action === 'object' && o.action !== null ? o.action as Record<string, unknown> : null
  const action = act && act.kind === 'update-harness' && typeof act.harness === 'string' && typeof act.need === 'string'
    ? { kind: 'update-harness' as const, harness: act.harness, need: act.need }
    : act && act.kind === 'connect-provider' && typeof act.harness === 'string'
      ? { kind: 'connect-provider' as const, harness: act.harness }
      : undefined
  return {
    ...(['queued', 'unconfirmed', 'confirmed', 'blocked'].includes(String(o.delivery)) ? { delivery: o.delivery as FleetActResult['delivery'] } : {}),
    ...(typeof o.messageId === 'string' ? { messageId: o.messageId } : {}),
    ok: o.ok === true, message, ...(id ? { id } : {}), ...(o.confirm === true ? { confirm: true } : {}), ...(failure ? { failure } : {}), ...(action ? { action } : {}),
    ...(o.ok !== true && o.memoryBudget === true ? { memoryBudget: true as const } : {}),
    ...(o.ok !== true && o.held === true ? { held: true as const } : {}),
    ...(o.ok !== true && o.memoryBudget === true && typeof o.queuedId === 'string' && o.queuedId !== '' ? { queuedId: o.queuedId } : {}),
  }
}

/**
 * A send that timed out is not a send that failed. Before the red sentence, look for the message in
 * the session's own conversation for a few seconds: if it is there, it went.
 */
export const SENT_CHECK_ATTEMPTS = 4
export const SENT_CHECK_INTERVAL_MS = 1_500

/** Does `text` appear among the user turns? Whitespace-normalised, so wrapping cannot hide it. */
export function textInUserTurns(
  turns: readonly { role?: string; text?: string }[],
  text: string,
): boolean {
  const norm = (v: string) => v.replace(/\s+/g, ' ').trim()
  const want = norm(text)
  if (!want) return false
  return turns.some(t => t.role === 'user' && typeof t.text === 'string' && norm(t.text).includes(want))
}

/** Is `text` among the server-held pending messages (delivered mid-turn, not yet in the transcript)? */
export function textInPending(pending: readonly { text?: string }[] | undefined, text: string): boolean {
  const norm = (v: string) => v.replace(/\s+/g, ' ').trim()
  const want = norm(text)
  if (!want) return false
  return (pending ?? []).some(p => typeof p.text === 'string' && norm(p.text) === want)
}

/**
 * Does a `/api/fleet/chat` answer show `text` as received — a user turn, or held in `pending`
 * (delivered mid-turn, not in the transcript yet)? The landed-check for a send whose answer was lost.
 */
export function chatHoldsText(
  b: { turns?: readonly { role?: string; text?: string }[]; pending?: readonly { text?: string }[] },
  text: string,
): boolean {
  return textInUserTurns(b.turns ?? [], text) || textInPending(b.pending, text)
}

/**
 * Ask `check` up to `attempts` times, `intervalMs` apart; `true` as soon as the message is seen.
 * A throwing check counts as "not seen yet" — it must never turn into the answer.
 */
export async function confirmSendLanded(
  check: () => Promise<boolean>,
  opts: { attempts?: number; intervalMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<boolean> {
  const attempts = opts.attempts ?? SENT_CHECK_ATTEMPTS
  const wait = opts.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)))
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await wait(opts.intervalMs ?? SENT_CHECK_INTERVAL_MS)
    try { if (await check()) return true } catch { /* not seen yet */ }
  }
  return false
}

/**
 * A prompt that carries a message ID and could not get an answer is NEVER settled by looking for an old
 * identical text in the conversation (that could "confirm" a new message with last week's). It stays
 * queued under the same ID and the durable endpoint settles it on the retry. The composer's one status
 * line words it, so no sentence is carried here.
 */
export function durablePromptFailure(req: { action: string; text?: string; messageId?: string }): FleetActResult | null {
  if (req.action !== 'prompt' || !req.text || !req.messageId) return null
  return { ok: false, delivery: 'queued', messageId: req.messageId, message: '' }
}

/** Calm, accurate wording for a send nobody could confirm — the composer offers Retry beside it. */
export function sendUnconfirmedMessage(lang: 'pt' | 'en'): string {
  return lang === 'pt'
    ? 'Não consegui confirmar que a mensagem chegou. Use "Tentar de novo" se ela não aparecer na conversa.'
    : 'Could not confirm the message arrived. Use "Retry" if it does not show up in the conversation.'
}
