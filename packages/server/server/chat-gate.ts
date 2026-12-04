/** PURE: may this machine serve the chat?
 *
 *  Chat spawns an assistant CLI on the host. It is the most powerful thing this server does, and
 *  until now it was on by default anywhere the exposure profile permitted it — so a machine
 *  installed for its metrics also shipped a shell, without anyone choosing that.
 *
 *  Two gates, and the order between them is the whole point:
 *  - `capable` is `CAPS.localChat`, decided by the exposure profile in `exposure.ts`. It is the
 *    SECURITY answer.
 *  - `preference` is the user's own switch, and it may only ever NARROW. A preference that could
 *    re-enable what `public` denied would be an opt-in that restores host power on an exposed
 *    instance, which `exposure.ts` exists to make impossible.
 *
 *  OWNER DECISION, 2026-09-29: an ABSENT preference now reads as ON (`preference !== false`), not
 *  OFF. Nay became real sessions and its chat button is on every screen; the owner's call is that
 *  the chat should work from the first run, the same reversal `editor-gate.ts` and `shell-gate.ts`
 *  carry since 2026-09-14. It used to read absence as OFF so that a machine installed for its
 *  metrics would not also ship a shell nobody chose — that is now the owner's accepted trade. An
 *  explicit `false` (a person who turned it off in Settings -> Chat) is respected exactly as before,
 *  and the SECURITY gate is untouched: `capable` still decides, so a `lan`/`public` profile stays OFF
 *  whatever the preference says. */
export function chatAllowed(capable: boolean, preference: boolean | undefined): boolean {
  return capable && preference !== false
}

/**
 * FLEET CHAT, SWITCHED OFF. `chatEnabled=false` used to close only `/api/fleet/nay`, `/api/chat-tty` and
 * `/api/chat-harnesses`, so a machine whose owner had turned the chat off still opened, resumed, forked
 * and fed sessions through `/api/fleet/new`, `/api/fleet/spawn`, `/api/fleet/attach` (upload) and
 * `/api/fleet/act`. The verbs below are the ones that START or CONTINUE a conversation; every one is a
 * 403 `chat_disabled` while the switch is off, in every profile (the switch only ever narrows `CAPS.localChat`).
 *
 * READING (list, events, closed, chat, chat-stream, chat-search, attachment) is deliberately NOT here:
 * whether a switched-off chat should still show old conversations is an open question for the owner
 * (the VM-EDGE 3.1 mockup asks it). `terminal` is here because it ends the protocol child and relaunches
 * the same conversation as a TUI. Verbs that act on a live dialog or tidy a row (approve by option number,
 * interrupt, kill, rename, note, forget, setMode…) are not: they open and send nothing new. An `approve`
 * that carries FREE TEXT (the dialog's "Type something" option) is a prompt in disguise and is closed.
 */
export const FLEET_CHAT_OPEN_VERBS: ReadonlySet<string> = new Set([
  'prompt', 'sendNow', 'broadcast', 'resume', 'reopenFell', 'fork', 'structured', 'terminal',
])

/** Does this `/api/fleet/act` request open, resume, fork or send into a conversation? */
export function fleetActNeedsChat(action: unknown, text?: unknown): boolean {
  if (action === 'approve') return text !== undefined && text !== null && text !== ''
  return typeof action === 'string' && FLEET_CHAT_OPEN_VERBS.has(action)
}

/** The ONE refusal every switched-off chat route answers with (`message` is what the web matches on). */
export function chatDisabledResponse(cors: Record<string, string>): Response {
  return new Response(JSON.stringify({
    ok: false,
    message: 'chat_disabled',
    error: 'chat_disabled',
    reason: 'The chat is turned off on this machine (preferences chatEnabled=false), so no session can be opened, resumed, forked or sent to. Turn it on in Settings -> Chat, on the machine that runs the server.',
  }), { status: 403, headers: { ...cors, 'Content-Type': 'application/json' } })
}
