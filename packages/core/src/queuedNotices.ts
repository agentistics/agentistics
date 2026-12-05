/**
 * queuedNotices.ts — PURE: the block that carries the notices an idle session did not get a turn for.
 *
 * A worker's `notice` to an idle session is queued instead of typed (each one cost a full turn). The queue
 * rides in FRONT of the next prompt that session receives, as one block; the server writes it and every
 * chat surface splits it off again, so it reads as a notice card and the prompt keeps its own bubble.
 */
import { unwrapAllPasted } from './injectedHeader'

const OPEN = /^\s*\[avisos enfileirados · (\d+)\]\r?\n/
const END = '[/avisos enfileirados]'

export interface QueuedNoticeLine { header: string; body: string }

export function composeQueuedBlock(notices: readonly QueuedNoticeLine[]): string {
  const line = (n: QueuedNoticeLine) =>
    `- ${n.header} ${n.body.split(END).join('').split(/\s*[\r\n]+\s*/).filter(Boolean).join(' ')}`
  return [`[avisos enfileirados · ${notices.length}]`, ...notices.map(line), END].join('\n')
}

/** A user turn that carried a block reads as two: the notices, then the prompt itself. */
export function splitQueuedTurns<T extends { role: string; text: string; at?: unknown }>(turns: readonly T[]): T[] {
  return turns.flatMap(t => {
    const split = t.role === 'user' ? splitQueuedNotices(t.text) : null
    if (!split) return [t]
    const block = { role: t.role, text: split.block, ...(t.at !== undefined ? { at: t.at } : {}) } as T
    return split.rest ? [block, { ...t, text: split.rest }] : [block]
  })
}

export function splitQueuedNotices(raw: string): { count: number; block: string; rest: string } | null {
  const text = unwrapAllPasted(raw)
  const open = OPEN.exec(text)
  if (!open) return null
  const end = text.indexOf(`\n${END}`)
  if (end < 0) return null
  const cut = end + 1 + END.length
  return { count: Number(open[1]), block: text.slice(0, cut).trimStart(), rest: text.slice(cut).replace(/^\s*\n/, '') }
}
