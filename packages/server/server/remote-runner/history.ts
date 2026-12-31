/**
 * remote-runner/history.ts — the history of the session, sent to the hub at the end of every turn (03-session-sync.md §12,
 * contract 1.31): `POST /v1/runner/{ws}/executions/{id}/history` `{epoch, turns: {fromSeq, toSeq, items}, card}`.
 *
 * It decides what to send; the ports read the conversation and post. `report()` NEVER throws and NEVER waits past its deadline:
 * whatever hangs (the local read, the identity renewal, the POST, the answer's body) is cancelled and left behind, and the turn's
 * end — the checkpoint, the final commit — goes on. The next turn sends the same turns again.
 *
 * `seq` of a turn = its index in the WHOLE conversation (the caller reads all of it, never a window). A resumed run does not know
 * what the hub holds, and may not read it back: it asks with a segment past the end, which the hub refuses with `409 out_of_order
 * {epoch, upTo}` and stores nothing. The hub answers a COUNT, which says nothing about what those turns are, so a resume goes on
 * in the same epoch only with proof: the confirmed cursor kept with the checkpoint (`snapshot`/`restore`), matching the hub's
 * epoch and count and the restored conversation. Without it, or after a rewrite (rewind, edit, compaction, an older checkpoint
 * than the hub's history), the next epoch is opened and everything is sent from 0.
 */
import { createHash } from 'node:crypto'
import type { ChatTurn } from '@agentistics/core'
import { readCappedObjectOrEmpty } from '../cloud/capped-body'

/** A segment is at most 1 MiB (§12); the margin covers the JSON around the items. */
export const SEGMENT_BYTES = 1024 * 1024 - 4096
export const CARD_BYTES = 8 * 1024
export const HISTORY_ATTEMPTS = 3
/** The whole of one `report()`. Short on purpose: a SIGTERM leaves about 30 s and the checkpoint still has to go. */
export const HISTORY_DEADLINE_MS = 15_000
/** No conversation reaches it: the segment that only asks the hub where it stands. */
const PROBE_SEQ = 2 ** 31

export interface HistoryCard {
  v: 1; title: string; harness: string; projectLabel: string; machineLabel: string
  startedAt: string; lastActivityAt: string; turns: number; model?: string; branch?: string
}
export interface HistoryBody { epoch: number; turns: { fromSeq: number; toSeq: number; items: ChatTurn[] }; card: HistoryCard }

export interface HistoryPorts {
  /** The whole conversation, oldest first, already scrubbed; null when there is none to read yet. */
  read(signal: AbortSignal): Promise<{ turns: ChatTurn[]; model?: string } | null>
  post(body: HistoryBody, signal: AbortSignal): Promise<Response>
  sleep(ms: number): Promise<void>
  now(): number
  log(line: string): void
}

export interface HistoryFacts { harness: string; projectLabel: string; machineLabel: string; model?: string; branch?: string }

/** `turns` turns of epoch `epoch` are at the hub; `hash` is of those turns as this conversation holds them. */
export interface HistoryCursor { epoch: number; turns: number; hash: string }

const size = (v: unknown) => Buffer.byteLength(JSON.stringify(v), 'utf8')
const hashOf = (turns: readonly ChatTurn[]) => createHash('sha256').update(JSON.stringify(turns.map(t => [t.role, t.at ?? '', t.text, t.tools ?? []]))).digest('hex')
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)
const restart = (epoch: number): HistoryCursor => ({ epoch, turns: 0, hash: hashOf([]) })

const isCursor = (v: unknown): v is HistoryCursor => {
  const c = v as Partial<HistoryCursor> | null
  return !!c && typeof c === 'object' && Number.isSafeInteger(c.epoch) && c.epoch! >= 0 && Number.isSafeInteger(c.turns) && c.turns! >= 0 && typeof c.hash === 'string'
}

/**
 * A turn that alone is past a segment is CUT, with a marker inside the item saying how many bytes of it are not there: the closed
 * body of §12 v1 has no way to send a turn in parts, and a turn is never dropped without a word.
 */
export function fitTurn(t: ChatTurn, max = SEGMENT_BYTES): ChatTurn {
  const total = size(t)
  if (total <= max) return t
  const cut = (n: number): ChatTurn => {
    // Never half of a surrogate pair.
    const text = t.text.slice(0, n).replace(/[\uD800-\uDBFF]$/, '')
    const kept: ChatTurn = { role: t.role, text, ...(t.at ? { at: t.at } : {}) }
    return { ...kept, text: `${text}\n[turno cortado: ${total - size(kept)} bytes]` }
  }
  let low = 0
  let high = t.text.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (size(cut(mid)) <= max) low = mid
    else high = mid - 1
  }
  return cut(low)
}

/** The turns from `from`, as many as one segment holds (at least one). */
export function segmentFrom(turns: readonly ChatTurn[], from: number, max = SEGMENT_BYTES): ChatTurn[] {
  const items: ChatTurn[] = []
  let used = 0
  for (let i = from; i < turns.length; i++) {
    // The two brackets of the array are part of the segment.
    const t = fitTurn(turns[i]!, max - 2)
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

export interface HistoryReporter {
  /** `withinMs` shortens the deadline; `cut` drops the report when it resolves. */
  report(o?: { withinMs?: number; cut?: Promise<void> }): Promise<void>
  /** What the hub confirmed, to be kept with the checkpoint; null: nothing is proven. */
  snapshot(): HistoryCursor | null
  /** What the restored checkpoint kept; anything that is not a cursor is ignored. */
  restore(kept: unknown): void
}

export function createHistoryReporter(facts: HistoryFacts, p: HistoryPorts, o: { resume: boolean; deadlineMs?: number }): HistoryReporter {
  const deadline = o.deadlineMs ?? HISTORY_DEADLINE_MS
  /** null: unknown (a resumed run, before the hub said). */
  let cursor: HistoryCursor | null = o.resume ? null : restart(0)
  /** A resumed run's proof, from its checkpoint. */
  let proven: HistoryCursor | null = null
  /** A segment that left and was never confirmed: the hub may hold it. */
  let attempted: { turns: number; hash: string } | null = null
  /** The hub does not take this session any more (`410 session_deleted`). */
  let over = false

  /** One segment, tried again while the failure may pass. null: it did not land. */
  async function send(body: HistoryBody, signal: AbortSignal): Promise<{ status: number; body: Record<string, unknown> } | null> {
    for (let i = 1; ; i++) {
      let why: string
      try {
        const r = await p.post(body, signal)
        const out = await readCappedObjectOrEmpty(r)
        if (signal.aborted) return null
        if (r.status === 200) return { status: 200, body: out }
        const code = typeof out.error === 'string' ? out.error.slice(0, 64) : `status_${r.status}`
        if (r.status === 409 && (code === 'out_of_order' || code === 'head_moved')) return { status: 409, body: out }
        why = `${r.status} ${code}`
        if (code === 'session_deleted') over = true
        if (r.status !== 429 && r.status < 500) { p.log(`history refused (${why})`); return null }
      } catch (e) {
        why = (e as Error).message
      }
      if (signal.aborted) return null
      if (i >= HISTORY_ATTEMPTS) { p.log(`history not sent after ${i} attempts (${why}); the next turn tries again`); return null }
      await p.sleep(1000 * i)
      if (signal.aborted) return null
    }
  }

  /** The hub's answer to `out_of_order`: go on from where it stands only when what it holds is PROVEN to be this conversation. */
  function adopt(out: Record<string, unknown>, turns: readonly ChatTurn[]): HistoryCursor | null {
    const epoch = out.epoch
    const upTo = (out.upTo as { turns?: unknown } | undefined)?.turns
    if (typeof epoch !== 'number' || typeof upTo !== 'number') return null
    // Nothing there to be wrong about.
    if (upTo === 0) return restart(Math.max(epoch, cursor?.epoch ?? 0))
    const known = cursor ?? proven
    if (known && epoch === known.epoch && upTo <= known.turns && known.turns <= turns.length && hashOf(turns.slice(0, known.turns)) === known.hash) {
      return { epoch, turns: upTo, hash: hashOf(turns.slice(0, upTo)) }
    }
    return restart(Math.max(epoch, cursor?.epoch ?? 0) + 1)
  }

  const rewritten = (turns: readonly ChatTurn[], of: { turns: number; hash: string }) => of.turns > turns.length || hashOf(turns.slice(0, of.turns)) !== of.hash

  async function run(signal: AbortSignal): Promise<void> {
    const read = await p.read(signal)
    if (signal.aborted || !read || read.turns.length === 0) return
    const { turns } = read
    const card = cardOf(facts, turns, read.model, p.now())
    if (!cursor) {
      const r = await send({ epoch: 0, turns: { fromSeq: PROBE_SEQ, toSeq: PROBE_SEQ, items: [] }, card }, signal)
      if (r?.status !== 409) return
      cursor = adopt(r.body, turns)
      if (!cursor) return
    }
    if (rewritten(turns, cursor) || (attempted && rewritten(turns, attempted))) { cursor = restart(cursor.epoch + 1); attempted = null }
    let lost = 0
    while (cursor.turns < turns.length) {
      const fromSeq: number = cursor.turns
      const items = segmentFrom(turns, fromSeq)
      const toSeq: number = fromSeq + items.length - 1
      const sent = { turns: toSeq + 1, hash: hashOf(turns.slice(0, toSeq + 1)) }
      attempted = sent
      const r = await send({ epoch: cursor.epoch, turns: { fromSeq, toSeq, items }, card }, signal)
      if (!r) return
      if (r.status === 200) { cursor = { epoch: cursor.epoch, ...sent }; attempted = null; continue }
      // A `409` that does not move us forward is not asked about for ever.
      if (++lost >= HISTORY_ATTEMPTS) { p.log('history not sent: the hub keeps refusing the order of the turns'); return }
      if (r.body.error === 'head_moved') continue
      const next = adopt(r.body, turns)
      if (!next) return
      cursor = next
    }
  }

  return {
    async report(o = {}) {
      if (over) return
      const cancel = new AbortController()
      let timer: ReturnType<typeof setTimeout> | undefined
      const within = Math.min(deadline, o.withinMs ?? deadline)
      let finished = false
      const late = new Promise<void>(done => {
        const leave = (why: string) => { if (finished || cancel.signal.aborted) return; cancel.abort(); p.log(why); done() }
        timer = setTimeout(() => leave(`history not sent in ${within} ms; the next turn tries again`), within)
        void o.cut?.then(() => leave('told to stop: the history being sent is dropped'))
      })
      const work = run(cancel.signal).catch((e: unknown) => { if (!cancel.signal.aborted) p.log(`history not sent: ${(e as Error).message}`) })
      try { await Promise.race([work, late]) } finally { finished = true; clearTimeout(timer) }
    },
    snapshot: () => cursor ?? proven,
    restore(kept) { if (isCursor(kept)) proven = { epoch: kept.epoch, turns: kept.turns, hash: kept.hash } },
  }
}
