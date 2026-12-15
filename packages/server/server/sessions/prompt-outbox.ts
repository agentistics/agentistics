/** Durable acceptance BEFORE pane writes. A restarted in-flight write is ambiguous, never replayed. */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { durableWrite } from '../durable-file'
import type { FleetActionRequest } from './fleet-row'

export type DeliveryState = 'queued' | 'unconfirmed' | 'confirmed' | 'blocked'
export interface DeliveryResult {
  ok: boolean
  message: string
  delivery?: DeliveryState
  messageId?: string
  id?: string
  confirm?: boolean
  failure?: 'prompt' | 'ended' | 'unconfirmed'
}
interface Entry {
  version: 1
  messageId: string
  digest: string
  state: DeliveryState | 'sending'
  request?: FleetActionRequest
  lang: 'pt' | 'en'
  localShell: boolean
  result?: DeliveryResult
  at: number
  order: number
  conversationId?: string
  confirmedAt?: number
}
/** Pending (not yet confirmed) messages are never discarded; they alone count against the cap. */
export const OUTBOX_PENDING_CAP = 10_000
/** A confirmed receipt only feeds the display projection rebuild: a few days and a bounded count are plenty. */
export const CONFIRMED_KEEP_MS = 3 * 24 * 60 * 60 * 1000
export const CONFIRMED_KEEP_MAX = 1000
/** A message that stayed queued this long without its session ever accepting it stops retrying by itself. */
export const QUEUE_TTL_MS = 24 * 60 * 60 * 1000
/** A refused or unconfirmed message nobody resent for this long clears itself; it stops counting against the cap. */
export const STALE_PENDING_MS = 7 * 24 * 60 * 60 * 1000
type EntryIndex = Pick<Entry, 'messageId' | 'state' | 'conversationId' | 'at' | 'order'> & { targetId: string }
const validId = (id: unknown): id is string => typeof id === 'string' && /^[\w-]{1,120}$/.test(id)
export function deliverySentence(state: DeliveryState, lang: 'pt' | 'en'): string {
  const pt = lang === 'pt'
  if (state === 'queued') return pt ? 'Na fila — a mensagem está guardada até esta sessão voltar a aceitar mensagens.' : 'Queued — the message is kept until this session accepts messages again.'
  if (state === 'confirmed') return pt ? 'Mensagem confirmada pela sessão.' : 'Message confirmed by the session.'
  return pt ? 'Ainda não enviado ou sem confirmação — confira a conversa antes de reenviar.' : 'Not sent yet or unconfirmed — check the conversation before resending.'
}

export function storeFullSentence(lang: 'pt' | 'en'): string {
  return lang === 'pt'
    ? `Há ${OUTBOX_PENDING_CAP} mensagens pendentes neste computador. Reenvie as que ainda importam; as demais se limpam sozinhas depois de 7 dias — a mensagem continua neste navegador.`
    : `${OUTBOX_PENDING_CAP} messages are pending on this machine. Resend the ones that still matter; the rest clear themselves after 7 days — the message stays in this browser.`
}
export function endedSentence(lang: 'pt' | 'en'): string {
  return lang === 'pt' ? 'A sessão não está mais aceitando mensagens. Reabra a conversa e reenvie.' : 'The session no longer accepts messages. Reopen the conversation and resend.'
}

export function createPromptOutbox(directory: string) {
  const active = new Map<string, { digest: string; job: Promise<DeliveryResult> }>()
  const lanes = new Map<string, Promise<DeliveryResult>>()
  let held: EntryIndex[] | null = null
  let cursor = 0
  let order = 0
  const pathFor = (id: string) => join(directory, `${id}.json`)
  /** The ONLY removal: one receipt file inside the outbox directory (never a task or delivery book). */
  const discard = (id: string): void => rmSync(pathFor(id), { force: true })
  const index = (e: Entry): EntryIndex => ({ messageId: e.messageId, state: e.state, conversationId: e.conversationId,
    at: e.at, order: e.order, targetId: e.request?.id ?? '' })
  function read(id: string): Entry | null {
    const path = pathFor(id)
    if (!existsSync(path)) return null
    const entry = JSON.parse(readFileSync(path, 'utf8')) as Entry
    if (entry.version !== 1 || entry.messageId !== id || !['queued', 'sending', 'unconfirmed', 'confirmed', 'blocked'].includes(entry.state)) throw new Error('Invalid delivery record')
    return entry
  }
  async function save(entry: Entry): Promise<void> {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    await durableWrite(pathFor(entry.messageId), JSON.stringify(entry), 0o600)
    if (held) {
      held = held.filter(e => e.messageId !== entry.messageId)
      held.push(index(entry))
    }
  }
  function result(entry: Entry): DeliveryResult {
    const delivery = entry.state === 'sending' ? 'unconfirmed' : entry.state
    return { ...(entry.result ?? { ok: delivery === 'confirmed', message: deliverySentence(delivery, entry.lang) }), delivery, messageId: entry.messageId }
  }
  async function submit(
    request: FleetActionRequest,
    lang: 'pt' | 'en',
    localShell: boolean,
    eligible: (explicit: boolean) => Promise<boolean | { ready: boolean; conversationId?: string; ended?: boolean }>,
    deliver: () => Promise<DeliveryResult>,
  ): Promise<DeliveryResult> {
    const id = request.messageId
    if (!validId(id)) return { ok: false, message: 'Invalid message ID.' }
    if (typeof request.id !== 'string' || !request.id || typeof request.text !== 'string' || !request.text.trim()) return { ok: false, message: 'Invalid prompt.' }
    // Only the payload actually accepted is retained. Verification/agent privileges are never persisted.
    const req: FleetActionRequest = { id: request.id, action: 'prompt', text: request.text ?? '', messageId: id,
      ...(request.asTask !== undefined ? { asTask: request.asTask } : {}),
      ...(request.packs ? { packs: request.packs } : {}), ...(request.confirm === true ? { confirm: true } : {}) }
    const digest = createHash('sha256').update(JSON.stringify(req)).digest('hex')
    const running = active.get(id)
    if (running) return running.digest === digest ? running.job : { ok: false, message: 'Message ID already belongs to another payload.' }
    const before = lanes.get(req.id) ?? Promise.resolve()
    const job = Promise.resolve().then(async (): Promise<DeliveryResult> => {
      let entry: Entry
      let fresh = false
      try {
        const previous = read(id)
        fresh = !previous
        if (previous && previous.digest !== digest) return { ok: false, message: 'Message ID already belongs to another payload.' }
        entry = previous ?? { version: 1, messageId: id, digest, request: req, lang, localShell, state: 'queued', at: Date.now(), order: order++ }
        if (entry.state === 'confirmed') return result(entry)
        if (entry.state === 'sending') { entry.state = 'unconfirmed'; await save(entry) }
        if (request.retryDelivery === true && (entry.state === 'unconfirmed' || entry.state === 'blocked')) {
          entry.state = 'queued'; delete entry.result
        }
        if (entry.state !== 'queued') return result(entry)
        if (!previous) {
          await replace(request.supersedes, id)
          prune()
          if (entries().filter(e => e.state !== 'confirmed').length >= OUTBOX_PENDING_CAP) return { ok: false, delivery: 'blocked', messageId: id, message: storeFullSentence(lang) }
        }
        await save(entry) // Must succeed before eligibility or any side effect.
      } catch {
        return { ok: false, delivery: 'blocked', messageId: id, message: lang === 'pt' ? 'Não foi possível guardar a mensagem no disco. Ela continua neste navegador.' : 'Could not save the message to disk. It remains in this browser.' }
      }
      try {
        await before
        const target = await eligible(fresh || request.retryDelivery === true)
        if (typeof target === 'object' && target.conversationId && entry.conversationId !== target.conversationId) {
          entry.conversationId = target.conversationId; await save(entry)
        }
        if (!target || (typeof target === 'object' && !target.ready)) {
          // A session that is gone, or a row nobody has seen for a day, will not take this by itself:
          // stop retrying and let the person resend on purpose.
          if ((typeof target === 'object' && target.ended && !fresh) || Date.now() - entry.at > QUEUE_TTL_MS) {
            entry.state = 'blocked'
            entry.result = { ok: false, failure: 'ended', message: endedSentence(lang) }
            await save(entry)
          }
          return result(entry)
        }
        entry.state = 'sending'; await save(entry)
        let out: DeliveryResult
        try { out = await deliver() } catch { out = { ok: false, failure: 'unconfirmed', message: deliverySentence('unconfirmed', lang) } }
        // A refusal by the pane guard (a dialog open, a stale snapshot) wrote NOTHING: it is transient,
        // so the message stays queued and is tried again — until it is a day old.
        const transient = !out.ok && out.failure === 'prompt' && Date.now() - entry.at <= QUEUE_TTL_MS
        entry.state = out.ok ? 'confirmed' : transient ? 'queued' : out.failure === 'unconfirmed' ? 'unconfirmed' : 'blocked'
        entry.result = out
        // A pane ACK can precede its transcript. Keep recovery bytes even if the display projection fails.
        if (out.ok) entry.confirmedAt = Date.now()
        await save(entry)
        return result(entry)
      } catch {
        // The pane MAY have received it. A disk failure after the write cannot authorize a retry.
        return { ok: false, delivery: 'unconfirmed', failure: 'unconfirmed', messageId: id, message: deliverySentence('unconfirmed', lang) }
      }
    })
    active.set(id, { digest, job })
    lanes.set(req.id, job)
    try { return await job } finally { active.delete(id); if (lanes.get(req.id) === job) lanes.delete(req.id) }
  }
  /** The browser replaced a refused/unconfirmed message (reopen or restore into the field): its record is dead weight. */
  async function replace(old: unknown, self: string): Promise<void> {
    if (!validId(old)) return
    try {
      const e = read(old)
      if (!e || (e.state !== 'blocked' && e.state !== 'unconfirmed') || old === self) return
      discard(old)
      if (held) held = held.filter(x => x.messageId !== old)
    } catch { /* an unreadable record is left alone */ }
  }
  let lastPrune = 0
  /** Drop what can never be useful again: old or surplus confirmed receipts, and refused/unconfirmed messages untouched for a week. A queued message is never pruned. */
  function prune(): void {
    const now = Date.now()
    if (now - lastPrune < 60_000) return
    lastPrune = now
    const confirmed = entries().filter(e => e.state === 'confirmed').sort((a, b) => b.at - a.at || b.order - a.order)
    const drop = [
      ...confirmed.filter((e, i) => i >= CONFIRMED_KEEP_MAX || now - e.at > CONFIRMED_KEEP_MS),
      ...entries().filter(e => (e.state === 'blocked' || e.state === 'unconfirmed') && now - e.at > STALE_PENDING_MS),
    ]
    if (!drop.length) return
    const gone = new Set(drop.map(e => e.messageId))
    for (const id of gone) { try { discard(id) } catch { /* it is pruned on a later pass */ } }
    held = entries().filter(e => !gone.has(e.messageId))
  }
  function entries(): EntryIndex[] {
    if (held) return held
    if (!existsSync(directory)) return []
    held = readdirSync(directory).filter(f => /^[\w-]{1,120}\.json$/.test(f)).flatMap(f => {
      try { const e = read(f.slice(0, -5)); return e ? [index(e)] : [] } catch { return [] }
    })
    return held
  }
  function queued(): Entry[] {
    const candidates = entries().filter(e => e.state === 'queued').sort((a, b) => a.at - b.at || a.order - b.order)
    if (!candidates.length) return []
    const start = cursor % candidates.length
    cursor = (start + 32) % candidates.length
    return [...candidates.slice(start), ...candidates.slice(0, start)].slice(0, 32).flatMap(e => {
      try { const current = read(e.messageId); return current?.request ? [current] : [] } catch { return [] }
    })
  }
  function* confirmedFor(ids: readonly string[], conversationId: string, skip: (id: string) => boolean = () => false): Generator<Entry> {
    const candidates = entries().filter(e => e.state === 'confirmed'
      && (ids.includes(e.targetId) || (conversationId !== '' && e.conversationId === conversationId)))
      .sort((a, b) => b.at - a.at || b.order - a.order).slice(0, 50)
    for (const e of candidates.reverse()) {
      if (skip(e.messageId)) continue
      try { const current = read(e.messageId); if (current?.request) yield current } catch { /* keep damaged state on disk */ }
    }
  }
  async function learnConversation(ids: readonly string[], conversationId: string): Promise<void> {
    if (!conversationId) return
    for (const e of entries()) {
      if (e.state !== 'confirmed' || e.conversationId || !ids.includes(e.targetId)) continue
      const current = read(e.messageId)
      if (current?.state === 'confirmed' && !current.conversationId) {
        current.conversationId = conversationId; await save(current)
      }
    }
  }
  return { submit, queued, confirmedFor, learnConversation }
}
