/**
 * remote-runner/history.ts — the history of the session, sent to the hub at the end of every turn (03-session-sync.md §12,
 * contract 1.31): `POST /v1/runner/{ws}/executions/{id}/history` `{epoch, turns: {fromSeq, toSeq, items}, card}`.
 *
 * It decides what to send; the ports read the conversation and post. `report()` NEVER throws: a refusal or a dead hub leaves the
 * cursor where it was, so the next turn sends the same turns again, and the turn's end goes on.
 *
 * `seq` of a turn = its index in the WHOLE conversation (the caller reads all of it, never a window). A resumed run does not know
 * what the hub holds, and may not read it back: it asks with a segment past the end, which the hub refuses with `409 out_of_order
 * {epoch, upTo}` and stores nothing. A conversation that no longer matches what was sent (rewind, edit, compaction, an older
 * checkpoint than the hub's history) opens the next epoch and sends from 0.
 */
import { createHash } from 'node:crypto'
import type { ChatTurn } from '@agentistics/core'
import { readCappedObjectOrEmpty } from '../cloud/capped-body'

/** A segment is at most 1 MiB (§12); the margin covers the JSON around the items. */
export const SEGMENT_BYTES = 1024 * 1024 - 4096
export const CARD_BYTES = 8 * 1024
export const HISTORY_ATTEMPTS = 3
/** No conversation reaches it: the segment that only asks the hub where it stands. */
const PROBE_SEQ = 2 ** 31

export interface HistoryCard {
  v: 1; title: string; harness: string; projectLabel: string; machineLabel: string
  startedAt: string; lastActivityAt: string; turns: number; model?: string; branch?: string
}
export interface HistoryBody { epoch: number; turns: { fromSeq: number; toSeq: number; items: ChatTurn[] }; card: HistoryCard }

export interface HistoryPorts {
  /** The whole conversation, oldest first, already scrubbed; null when there is none to read yet. */
  read(): Promise<{ turns: ChatTurn[]; model?: string } | null>
  post(body: HistoryBody): Promise<Response>
  sleep(ms: number): Promise<void>
  now(): number
  log(line: string): void
}

export interface HistoryFacts { harness: string; projectLabel: string; machineLabel: string; model?: string; branch?: string }

/** `upTo` turns of epoch `epoch` are at the hub; `hash` is of those turns as they were sent. */
interface Cursor { epoch: number; turns: number; hash: string }

const size = (v: unknown) => Buffer.byteLength(JSON.stringify(v), 'utf8')
const hashOf = (turns: readonly ChatTurn[]) => createHash('sha256').update(JSON.stringify(turns.map(t => [t.role, t.at ?? '', t.text, t.tools ?? []]))).digest('hex')
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)

/** A turn that alone is past a segment is cut to fit: the hub's closed body has no way to send it in parts. */
export function fitTurn(t: ChatTurn, max = SEGMENT_BYTES): ChatTurn {
  if (size(t) <= max) return t
  for (let n = Math.floor(max / 2); n > 0; n = Math.floor(n / 2)) {
    const cut: ChatTurn = { role: t.role, text: clip(t.text, n), ...(t.at ? { at: t.at } : {}) }
    if (size(cut) <= max) return cut
  }
  return { role: t.role, text: '', ...(t.at ? { at: t.at } : {}) }
}

/** The turns from `from`, as many as one segment holds (at least one). */
export function segmentFrom(turns: readonly ChatTurn[], from: number, max = SEGMENT_BYTES): ChatTurn[] {
  const items: ChatTurn[] = []
  let used = 0
  for (let i = from; i < turns.length; i++) {
    const t = fitTurn(turns[i]!, max)
    const n = size(t) + 1
    if (items.length && used + n > max) break
    items.push(t)
    used += n
  }
  return items
}

export function cardOf(facts: HistoryFacts, turns: readonly ChatTurn[], model: string | undefined, now: number): HistoryCard {
  const first = turns.find(t => t.role === 'user' && t.text.trim())
  const iso = new Date(now).toISOString()
  const used = model ?? facts.model
  const card: HistoryCard = {
    v: 1, title: clip(first?.text.trim().split('\n')[0] ?? '', 200), harness: facts.harness, projectLabel: clip(facts.projectLabel, 200), machineLabel: facts.machineLabel,
    startedAt: turns[0]?.at ?? iso, lastActivityAt: turns.at(-1)?.at ?? iso, turns: turns.length,
    ...(used ? { model: clip(used, 100) } : {}), ...(facts.branch ? { branch: clip(facts.branch, 200) } : {}),
  }
  // Every field is clipped far below the cap; a title of wide characters is the only one that could still matter.
  return size(card) <= CARD_BYTES ? card : { ...card, title: '' }
}

export interface HistoryReporter { report(): Promise<void> }

export function createHistoryReporter(facts: HistoryFacts, p: HistoryPorts, o: { resume: boolean }): HistoryReporter {
  /** null: unknown (a resumed run, before the hub said). */
  let cursor: Cursor | null = o.resume ? null : { epoch: 0, turns: 0, hash: hashOf([]) }
  /** The hub does not take this session any more (`410 session_deleted`). */
  let over = false

  /** One segment, tried again while the failure may pass. null: it did not land. */
  async function send(body: HistoryBody): Promise<{ status: number; body: Record<string, unknown> } | null> {
    for (let i = 1; ; i++) {
      let why: string
      try {
        const r = await p.post(body)
        const out = await readCappedObjectOrEmpty(r)
        if (r.status === 200) return { status: 200, body: out }
        const code = typeof out.error === 'string' ? out.error.slice(0, 64) : `status_${r.status}`
        if (r.status === 409 && (code === 'out_of_order' || code === 'head_moved')) return { status: 409, body: out }
        why = `${r.status} ${code}`
        if (code === 'session_deleted') over = true
        if (r.status !== 429 && r.status < 500) { p.log(`history refused (${why})`); return null }
      } catch (e) {
        why = (e as Error).message
      }
      if (i >= HISTORY_ATTEMPTS) { p.log(`history not sent after ${i} attempts (${why}); the next turn tries again`); return null }
      await p.sleep(1000 * i)
    }
  }

  /** The hub's answer to `out_of_order`: go on from where it stands, or rewrite in the next epoch when it cannot be where we are. */
  function adopt(out: Record<string, unknown>, turns: readonly ChatTurn[]): Cursor | null {
    const epoch = out.epoch
    const upTo = (out.upTo as { turns?: unknown } | undefined)?.turns
    if (typeof epoch !== 'number' || typeof upTo !== 'number') return null
    const mine = cursor?.epoch
    // The hub is in an epoch we did not write (a resume finds what an earlier run left; that one is ours to go on).
    if ((mine !== undefined && epoch > mine) || upTo > turns.length) return { epoch: epoch + 1, turns: 0, hash: hashOf([]) }
    return { epoch: Math.max(epoch, mine ?? epoch), turns: upTo, hash: hashOf(turns.slice(0, upTo)) }
  }

  async function run(): Promise<void> {
    const read = await p.read()
    if (!read || read.turns.length === 0) return
    const { turns } = read
    const card = cardOf(facts, turns, read.model, p.now())
    if (!cursor) {
      const r = await send({ epoch: 0, turns: { fromSeq: PROBE_SEQ, toSeq: PROBE_SEQ, items: [] }, card })
      if (r?.status !== 409) return
      cursor = adopt(r.body, turns)
      if (!cursor) return
    }
    if (cursor.turns > turns.length || hashOf(turns.slice(0, cursor.turns)) !== cursor.hash) cursor = { epoch: cursor.epoch + 1, turns: 0, hash: hashOf([]) }
    let lost = 0
    while (cursor.turns < turns.length) {
      const fromSeq: number = cursor.turns
      const items = segmentFrom(turns, fromSeq)
      const toSeq: number = fromSeq + items.length - 1
      const r = await send({ epoch: cursor.epoch, turns: { fromSeq, toSeq, items }, card })
      if (!r) return
      if (r.status === 200) { cursor = { epoch: cursor.epoch, turns: toSeq + 1, hash: hashOf(turns.slice(0, toSeq + 1)) }; continue }
      // A `409` that does not move us forward is not asked about for ever.
      if (++lost >= HISTORY_ATTEMPTS) { p.log('history not sent: the hub keeps refusing the order of the turns'); return }
      if (r.body.error === 'head_moved') continue
      const next = adopt(r.body, turns)
      if (!next) return
      cursor = next
    }
  }

  return {
    async report() {
      if (over) return
      try { await run() } catch (e) { p.log(`history not sent: ${(e as Error).message}`) }
    },
  }
}
