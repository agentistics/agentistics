import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChatAct } from '../components/sessions/chatSource'
import { composerOutbox, shouldAutoRetry, type KeptPrompt, type OutgoingPrompt } from '../lib/composerOutbox'
import { composerStorageFailed, onComposerStorageFailure } from '../lib/composerPersistence'

/** Recovery lives outside the component; an interrupted request cannot take the only copy with it. */
export function useComposerDelivery(conversation: string, sessionId: string, raw: ChatAct, native: boolean, direct = false) {
  // `direct` (the Home composer, `composerFront.ts`): there is no session to recover into, so nothing
  // is kept in the outbox — a refusal just puts the words back in the field.
  const [, changed] = useState(0)
  const current = useRef(raw); current.current = raw
  const [storageError, setStorageError] = useState(composerStorageFailed)
  const prepare = useCallback((req: Omit<OutgoingPrompt, 'messageId'> & { messageId?: string }) => {
    if (direct) return { ...req, messageId: req.messageId ?? 'direct' } as OutgoingPrompt
    try {
      // A refused message the person restored into the field is replaced by this one: the server drops its record too.
      const replaced = req.confirm ? composerOutbox.list().find(p => p.state === 'blocked' && p.request.messageId !== req.messageId
        && p.request.id === req.id && p.request.text === req.text && !p.request.confirm) : undefined
      const prepared = composerOutbox.prepare(replaced ? { ...req, supersedes: replaced.request.messageId } : req, conversation, native)
      if (replaced) { try { composerOutbox.supersede(replaced.request.messageId) } catch { setStorageError(true) } }
      return prepared
    }
    catch { setStorageError(true); return null }
  }, [conversation, native, direct])
  const act = useCallback<ChatAct>(async req => {
    if (direct || req.action !== 'prompt' || req.handoff || req.packAnswer) return current.current(req)
    const ready = prepare({ ...req, action: 'prompt', text: req.text ?? '' })
    if (!ready) return { ok: false, message: 'Browser storage is unavailable. Keep this draft open.' }
    const held = composerOutbox.list().find(p => p.request.messageId === ready.messageId)!
    return composerOutbox.send(held, r => current.current(r))
  }, [prepare, direct])
  useEffect(() => {
    if (direct) return
    const update = () => changed(n => n + 1)
    const unsubscribe = composerOutbox.subscribe(update)
    const offFailure = onComposerStorageFailure(() => setStorageError(true))
    // A first send can precede the conversation link; carry its recovery entry along with scratch.
    for (const p of composerOutbox.list()) {
      if (p.conversation === `row:${sessionId}` && conversation.startsWith('conv:')) {
        try { composerOutbox.save({ ...p, conversation }) } catch { setStorageError(true) }
      }
    }
    const retry = () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return
      for (const p of composerOutbox.list()) {
        if (shouldAutoRetry(p, conversation, sessionId)) {
          void composerOutbox.send(p, r => current.current(r))
        }
      }
    }
    retry()
    const timer = setInterval(retry, 5000)
    window.addEventListener('online', retry)
    window.addEventListener('storage', update)
    return () => { unsubscribe(); offFailure(); clearInterval(timer); window.removeEventListener('online', retry); window.removeEventListener('storage', update) }
  }, [conversation, sessionId, direct])
  const resend = async (p: KeptPrompt) => {
    if (p.request.id !== sessionId) {
      // The person reopened the conversation and explicitly chose to send into its new row.
      // The old server record is never replayed into that new destination.
      const next = prepare({ ...p.request, id: sessionId, messageId: crypto.randomUUID(), supersedes: p.request.messageId })
      if (!next) return
      const replacement = composerOutbox.list().find(q => q.request.messageId === next.messageId)!
      try { composerOutbox.supersede(p.request.messageId) } catch { setStorageError(true); return }
      await composerOutbox.send(replacement, r => current.current(r))
    } else await composerOutbox.send(p, r => current.current(r), true)
  }
  return { act, prepare, resend, storageError, pending: composerOutbox.list().filter(p => p.conversation === conversation) }
}
