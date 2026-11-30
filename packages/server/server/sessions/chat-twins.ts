/**
 * chat-twins.ts — PURE: a user turn the reader holds TWICE, with the same words at the same instant, is
 * one message, and only its first occurrence is kept.
 *
 * CHAT.MSG-MEIO-DO-TURNO (owner, 2026-11-29, "bug crítico"). A message the person sends while the
 * assistant is working is written by Claude Code as a `queued_command` ATTACHMENT (its own `uuid`, plus
 * `source_uuid` = the uuid of the prompt that was sent), and the structured driver (`claude-stream-json`)
 * receives its `isReplay` echo carrying `source_uuid`. On a RE-ATTACH (the server restarted under a live
 * relay) the driver reads the transcript tail again — the message is there, in place — and replays the
 * frames the pipe carried; it recognises an echo as history only by the LINE's own uuid, so this echo
 * was appended at the END of the window. The chat then showed the question once at its own time and
 * again below the newest reply, looking unanswered.
 *
 * The two copies carry the identical text and the identical timestamp (the CLI stamps both with the
 * enqueue instant), and two messages really sent twice never share a millisecond, so (text, at) is an
 * exact key — what cannot be shown to be a twin is kept. A turn with no recorded time is never judged,
 * nor a system note (its `text` is the note's LABEL, so two distinct notes in the same millisecond would
 * collide — QA measured two task-notifications sharing a millisecond in a real transcript).
 * The source fix belongs to the engine's driver; this guard sits in `finishChatRead`, the one step every
 * reader's payload goes through (legacy, adapter follow, adapter history, the stream).
 */
import type { ChatTurn } from '@agentistics/core'

export function dropEchoedTwins<T extends ChatTurn>(turns: T[]): T[] {
  const seen = new Set<string>()
  let dropped = false
  const out: T[] = []
  for (const t of turns) {
    if (t.role === 'user' && !t.system && typeof t.at === 'string' && t.at !== '') {
      const key = `${t.at}\u0000${t.text}`
      if (seen.has(key)) { dropped = true; continue }
      seen.add(key)
    }
    out.push(t)
  }
  return dropped ? out : turns
}
