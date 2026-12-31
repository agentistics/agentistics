/**
 * remote-runner/turn-prompt.ts — PURE: the person's last request in a Claude Code transcript, for `open-turn` (RN.9 §1.3).
 *
 * The request exists only in the container; if the container dies mid-turn it has to be told to the hub at the turn's start.
 * `prompt: null` means "cannot be redone" (too big, an attachment that would not survive the sandbox, a slash command): the
 * screen then asks the person to send it again. `id` is the transcript entry's own uuid, so the same request is told once.
 */
export const MAX_PROMPT_BYTES = 64 * 1024

export interface TurnPrompt { id: string; prompt: string | null }

interface Entry {
  type?: unknown; uuid?: unknown; isMeta?: unknown; isSidechain?: unknown; isCompactSummary?: unknown
  message?: { content?: unknown }
}

/** Entries the harness writes as `user` that are not a request of the person. */
const NOT_A_REQUEST = /^\s*(<local-command|<bash-|<task-notification|<system-reminder|Caveat:|\[Request interrupted)/
const ATTACHMENT = /\/\.agentistics\/attachments\/|\[Image #\d+\]/

function readRequest(e: Entry): string | null | undefined {
  if (e.type !== 'user' || e.isMeta === true || e.isSidechain === true || e.isCompactSummary === true) return undefined
  const c = e.message?.content
  let body: string
  if (typeof c === 'string') body = c
  else if (Array.isArray(c)) {
    const blocks = c as { type?: unknown; text?: unknown }[]
    if (blocks.some(b => b.type === 'tool_result')) return undefined
    // An image or a document block: the bytes are not in the text, so it cannot be sent again.
    if (blocks.some(b => b.type !== 'text')) return null
    body = blocks.map(b => String(b.text ?? '')).join('\n')
  } else return undefined
  if (!body.trim() || NOT_A_REQUEST.test(body)) return undefined
  if (body.trimStart().startsWith('<command-')) return null
  if (ATTACHMENT.test(body) || Buffer.byteLength(body, 'utf8') > MAX_PROMPT_BYTES) return null
  return body
}

/** The newest request in the transcript, or `null` when it has none. Unreadable lines are skipped. */
export function lastRequest(jsonl: string): TurnPrompt | null {
  const lines = jsonl.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i]!.includes('"user"')) continue
    let e: Entry
    try { e = JSON.parse(lines[i]!) as Entry } catch { continue }
    if (typeof e.uuid !== 'string') continue
    const p = readRequest(e)
    if (p !== undefined) return { id: e.uuid, prompt: p }
  }
  return null
}
