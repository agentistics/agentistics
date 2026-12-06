/**
 * notice-queue.ts — PURE: notices an idle session was not given a turn for, held until its next prompt.
 *
 * The queue lives ON THE SESSION'S REGISTRY ROW (`ManagedSession.queuedNotices`, like `lastMessage`), so
 * it survives a server restart and is seen by whichever process types the next prompt. This module does
 * no IO; the registry appends and drops under its own lock.
 */
import { composeQueuedBlock, type QueuedNoticeLine } from '@agentistics/core'

/** `folded`: how many earlier notices from the same sender were grouped into this one (per-sender cap). */
export interface QueuedNotice extends QueuedNoticeLine { qid: string; at: number; folded?: number }

/** Newest notices kept per sender; older ones are folded into a count so a chatty worker cannot flood the block. */
export const QUEUE_MAX_PER_SENDER = 5

/** The sending session named in a notice header, or '' when it has none. */
export function noticeSender(header: string): string {
  return /^\[from session ([^\s\]·]+)/.exec(header)?.[1] ?? ''
}

/**
 * PURE. `list` + `added`, with at most `QUEUE_MAX_PER_SENDER` entries per sender: the oldest ones are dropped and
 * counted in `folded` on that sender's oldest remaining entry (the block says how many earlier ones were grouped).
 */
export function appendNotice(list: readonly QueuedNotice[], added: QueuedNotice): QueuedNotice[] {
  const from = noticeSender(added.header)
  const all = [...list, added]
  if (!from) return all
  const mine = all.filter(n => noticeSender(n.header) === from)
  const over = mine.length - QUEUE_MAX_PER_SENDER
  if (over <= 0) return all
  const gone = mine.slice(0, over)
  const dropped = new Set(gone.map(n => n.qid))
  const folded = gone.reduce((sum, n) => sum + 1 + (n.folded ?? 0), 0)
  const keepFirst = mine[over]!.qid
  return all.filter(n => !dropped.has(n.qid)).map(n => (n.qid === keepFirst ? { ...n, folded: (n.folded ?? 0) + folded } : n))
}

export const QUEUE_KEEP_MS = 14 * 24 * 60 * 60 * 1000
export const QUEUE_MAX_PER_SESSION = 50

export interface QueueRow { id: string; conversationId?: string | undefined; queuedNotices?: readonly QueuedNotice[] | undefined }

export interface QueueStore {
  rows: () => Promise<readonly QueueRow[]>
  /** Remove these entries, wherever they are. */
  drop: (qids: ReadonlySet<string>) => Promise<unknown>
}

/** The stored list, only well-formed entries: the registry is a hand-editable file. */
export function sanitizeQueuedNotices(raw: unknown): QueuedNotice[] {
  if (!Array.isArray(raw)) return []
  return (raw as Partial<QueuedNotice>[]).flatMap(n => (
    n && typeof n.qid === 'string' && typeof n.header === 'string' && typeof n.body === 'string' && Number.isFinite(n.at)
      ? [{ qid: n.qid, header: n.header, body: n.body, at: n.at!, ...(Number.isFinite(n.folded) && n.folded! > 0 ? { folded: n.folded! } : {}) }]
      : []))
}

/** Oldest first. A reopen mints a new row, so every row of the same conversation counts. */
export function queuedFor(rows: readonly QueueRow[], target: { id: string; conversationId?: string | undefined }, now = Date.now()): QueuedNotice[] {
  return rows
    .filter(r => r.id === target.id || (!!target.conversationId && r.conversationId === target.conversationId))
    .flatMap(r => r.queuedNotices ?? [])
    .filter(n => now - n.at < QUEUE_KEEP_MS)
    .sort((a, b) => a.at - b.at)
}

/** Entries a send in flight is already carrying. */
const claimed = new Set<string>()

/**
 * Type `text` through `send`, with whatever is queued for `target` in front of it. The queue is cleared
 * only when the send landed. A `/` command or `!` line goes alone: a prefix would turn it into prose.
 */
export async function deliverWithQueued(
  store: QueueStore,
  target: { id: string; conversationId?: string | undefined },
  text: string,
  send: (outgoing: string) => Promise<boolean>,
): Promise<boolean> {
  const waiting = /^\s*[/!]/.test(text) ? [] : queuedFor(await store.rows().catch(() => []), target)
  // Nothing is awaited between this filter and the claim, so two sends cannot both take an entry.
  const notices = waiting.filter(n => !claimed.has(n.qid))
  if (notices.length === 0) return send(text)
  const ids = new Set(notices.map(n => n.qid))
  for (const id of ids) claimed.add(id)
  try {
    const lines = notices.map(n => (n.folded ? { header: n.header, body: `${n.body} (+${n.folded} avisos anteriores deste remetente agrupados)` } : n))
    const sent = await send(`${composeQueuedBlock(lines)}\n${text}`)
    // A failed clear after a landed send repeats the notices once; it never loses them.
    if (sent) await store.drop(ids).catch(() => {})
    return sent
  } finally {
    for (const id of ids) claimed.delete(id)
  }
}
