import type { FleetActResult } from './fleetAct'
import { browserStorage, noteComposerStorageFailure } from './composerPersistence'
import { randomId } from './uid'

export interface OutgoingPrompt {
  id: string
  action: 'prompt'
  text: string
  messageId: string
  asTask?: import('@agentistics/core').ComposerTaskOptions
  packs?: string[]
  confirm?: boolean
  retryDelivery?: boolean
  /** The refused/unconfirmed message this one replaces; the server drops its record. */
  supersedes?: string
}
export interface KeptPrompt {
  request: OutgoingPrompt
  conversation: string
  state: 'queued' | 'unconfirmed' | 'blocked'
  native: boolean
}
export const OUTBOX_PREFIX = 'agentistics:outbox:v1:'
type Disk = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>

export function createComposerOutbox(storage: Disk | null | (() => Disk | null)) {
  const disk = () => typeof storage === 'function' ? storage() : storage
  const listeners = new Set<() => void>()
  const active = new Map<string, Promise<FleetActResult>>()
  const changed = () => { for (const l of listeners) { try { l() } catch { /* acceptance is already durable */ } } }
  function list(): KeptPrompt[] {
    const store = disk()
    if (!store) return []
    const result: KeptPrompt[] = []
    try {
      for (let i = 0; i < store.length; i++) {
        const key = store.key(i)
        if (!key?.startsWith(OUTBOX_PREFIX)) continue
        const raw = store.getItem(key)
        try {
          const p = JSON.parse(raw!) as KeptPrompt
          if (p.request?.action === 'prompt' && typeof p.request.text === 'string' && typeof p.conversation === 'string'
            && key === OUTBOX_PREFIX + p.request.messageId && ['queued', 'blocked', 'unconfirmed'].includes(p.state)) result.push(p)
        } catch { /* a malformed entry is never dispatched or overwritten */ }
      }
    } catch { noteComposerStorageFailure() }
    return result
  }
  function save(p: KeptPrompt): void {
    const store = disk()
    if (!store) throw new Error('Durable browser storage unavailable')
    store.setItem(OUTBOX_PREFIX + p.request.messageId, JSON.stringify(p))
    changed()
  }
  function prepare(req: Omit<OutgoingPrompt, 'messageId'> & { messageId?: string }, conversation: string, native = false): OutgoingPrompt {
    const { retryDelivery: _gesture, ...payload } = req
    const request = { ...payload, messageId: req.messageId ?? randomId() }
    const old = list().find(p => p.request.messageId === request.messageId)
    if (old && JSON.stringify({ ...old.request, retryDelivery: undefined }) !== JSON.stringify({ ...request, retryDelivery: undefined })) throw new Error('Message ID already used')
    save(old ?? { request, conversation, native, state: 'queued' })
    return request
  }
  async function send(p: KeptPrompt, deliver: (r: OutgoingPrompt) => Promise<FleetActResult>, explicit = false): Promise<FleetActResult> {
    const id = p.request.messageId
    const running = active.get(id)
    if (running) return running
    const job = (async () => {
      try {
        // A native source has a separate API. Without a verified receipt, do not replay it on reload.
        if (p.native) save({ ...p, state: 'unconfirmed' })
        const out = await deliver({ ...p.request, ...(explicit ? { retryDelivery: true } : {}) })
        if (out.confirm) {
          // The field/dialog restoration happens in the caller. Keep the durable copy through that window.
          save({ ...p, state: 'blocked' })
          const { delivery: _state, ...confirmation } = out
          return confirmation
        }
        if (out.delivery === 'confirmed' || (p.native && out.ok)) {
          const store = disk()
          if (!store) throw new Error('Durable browser storage unavailable')
          store.removeItem(OUTBOX_PREFIX + id); changed()
          return { ...out, delivery: 'confirmed' as const }
        } else {
          const state = out.delivery ?? (out.ok || out.failure === 'unconfirmed' ? 'unconfirmed' : 'blocked')
          save({ ...p, state })
          return { ...out, ok: false, delivery: state }
        }
      } catch {
        // A network error is safe to retry with the SAME ID against the durable server outbox.
        // If saving the new state failed, keep the existing full record; never claim success.
        return { ok: false, delivery: p.native ? 'unconfirmed' as const : p.state, message: '' }
      }
    })()
    active.set(id, job)
    try { return await job } finally { active.delete(id) }
  }
  return { list, prepare, send, save,
    supersede(id: string) {
      const store = disk()
      if (!store) throw new Error('Durable browser storage unavailable')
      store.removeItem(OUTBOX_PREFIX + id); changed()
    },
    subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l) } } }
}

// A module can load before the browser (SSR/hydration); resolve storage at the actual gesture.
export const composerOutbox = createComposerOutbox(() => browserStorage('localStorage'))
/** The ONE status line of a kept message. It never repeats the action: the Resend button is the action. */
export function outboxSentence(state: KeptPrompt['state'], pt: boolean): string {
  if (state === 'queued') return pt ? 'Na fila — a mensagem está guardada até haver conexão e a sessão aceitar mensagens.' : 'Queued — the message is saved until connected and the session accepts messages.'
  if (state === 'unconfirmed') return pt ? 'Aguardando confirmação — confira a conversa para ver se chegou.' : 'Awaiting confirmation — check the conversation to see if it arrived.'
  return pt ? 'Ainda não enviado.' : 'Not sent yet.'
}
/** Why the Resend button is off when the session has ended. */
export const outboxEndedReason = (pt: boolean) => pt ? 'Sessão encerrada — reabra para enviar' : 'Session ended — reopen to send'
export const outboxResendLabel = (pt: boolean) => pt ? 'Reenviar' : 'Resend'
/**
 * Only a message that was never attempted may be sent again without a gesture. An ambiguous
 * (`unconfirmed`) or refused (`blocked`) one waits for the person's explicit Resend, and a native
 * source has a separate API that is never replayed on reload.
 */
export function shouldAutoRetry(p: Pick<KeptPrompt, 'state' | 'native' | 'conversation'> & { request: Pick<OutgoingPrompt, 'id'> }, conversation: string, sessionId: string): boolean {
  return p.conversation === conversation && p.request.id === sessionId && p.state === 'queued' && !p.native
}
