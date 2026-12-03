/**
 * useVoiceRecorder — a composer's view of the page's ONE recorder (`voiceController.ts`).
 *
 * It owns no devices. It says which session the composer belongs to, shows that session's recording
 * and drafts, and forwards the gestures. Unmounting (leaving the session) changes NOTHING about a
 * running recording; nothing is ever sent without the person pressing send or letting go.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { IDLE, elapsedMs, isApplePlatform, isRecordShortcut, recording, type RecEvent } from './voiceRecorder'
import { draftOf, voiceController, type VoiceController, type VoiceHandlers, type VoiceMode, type VoiceRecording } from './voiceController'
import type { VoiceDraft } from './voiceStore'

export type { VoiceRecording }

export type { VoiceRecorder } from './voiceTypes'
import type { VoiceRecorder } from './voiceTypes'

export function useVoiceRecorder({ lang, onSend, onAdd, onNotice, shortcut, origin = 'anon', sessionId = origin, label, controller }: {
  lang: 'pt' | 'en'
  /** Answer `true` only once delivered: that is when the audio is deleted. */
  onSend: VoiceHandlers['onSend']
  /** "+" on a recording that becomes text: `true` once the words are in the field. */
  onAdd?: VoiceHandlers['onAdd']
  onNotice: (sentence: string) => void
  /** The session's title, for the indicator shown outside this chat. */
  label?: string
  /**
   * CHAT.AUDIO-R2: Ctrl+R (Cmd+R on Apple) starts a hands-free recording and stops (sends) it.
   * `root` is the chat it belongs to; `enabled` false still swallows the key inside the chat (a
   * reload there would throw the draft away) but says why nothing started.
   */
  shortcut?: { root: React.RefObject<HTMLElement | null>; enabled: boolean }
  /** The conversation (`scratchKey`) and row this composer writes to. */
  origin?: string
  sessionId?: string
  /** Tests only; the page has one. */
  controller?: VoiceController
}): VoiceRecorder {
  const pt = lang === 'pt'
  const c = controller ?? voiceController()
  const snap = useSyncExternalStore(c.subscribe, c.getSnapshot, c.getSnapshot)
  const mine = useMemo(() => ({ origin, sessionId }), [origin, sessionId])
  const active = snap.active && draftOf(snap.active, mine) ? snap.active : null
  const state = active?.state ?? IDLE
  const stateRef = useRef(state); stateRef.current = state
  const [elapsed, setElapsed] = useState(0)
  const handlers = useRef<VoiceHandlers>({ lang, onSend, onAdd, onNotice })
  handlers.current = { lang, onSend, onAdd, onNotice }
  const labelRef = useRef(label); labelRef.current = label

  useEffect(() => c.attach(mine, () => handlers.current), [c, mine])
  // A recording a crash or a reload left behind shows up as soon as a composer is there.
  useEffect(() => { void c.restore().catch(() => {}) }, [c])

  const from = useCallback(() => ({ ...mine, label: labelRef.current, lang: handlers.current.lang }), [mine])
  const dispatch = useCallback((e: RecEvent) => c.dispatch(e, from()), [c, from])

  // The timer, while recording.
  useEffect(() => {
    if (!recording(state)) { setElapsed(0); return }
    const tick = () => setElapsed(elapsedMs(stateRef.current, performance.now()))
    tick()
    const t = setInterval(tick, 200)
    return () => clearInterval(t)
  }, [state])

  // Ctrl+R / Cmd+R. Several chats can be on screen (split view, the Nay dock): the one holding the
  // focus owns the key; with the focus in no chat, the FIRST chat in the page does. Outside every
  // chat the browser keeps its reload (`ownsShortcut`).
  // Taken at COMMIT: a render React throws away must not hand the key a root that was never attached.
  const shortcutRef = useRef(shortcut)
  useLayoutEffect(() => { shortcutRef.current = shortcut })
  const hasShortcut = shortcut !== undefined
  useEffect(() => {
    if (!hasShortcut || typeof window === 'undefined') return
    const mac = isApplePlatform(navigator.platform ?? '', navigator.userAgent ?? '')
    const onKey = (e: KeyboardEvent) => {
      const sc = shortcutRef.current
      const root = sc?.root.current
      if (!sc || !root || !isRecordShortcut(e, mac)) return
      if (!ownsShortcut(root, document.activeElement)) return
      e.preventDefault()
      e.stopPropagation()
      if (e.repeat) return
      const phase = stateRef.current.phase
      if (phase === 'idle' && !sc.enabled) {
        handlers.current.onNotice(pt ? 'Esta sessão não está aceitando mensagens agora.' : 'This session is not taking messages right now.')
        return
      }
      dispatch({ type: 'key', at: performance.now() })
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [hasShortcut, dispatch, pt])

  const drafts = useMemo(() => snap.drafts.filter(d => draftOf(d, mine)), [snap.drafts, mine])
  const sendDraft = useCallback((d: VoiceDraft) => c.sendDraft(d, handlers.current.onSend), [c])
  const discardDraft = useCallback((id: string) => c.discard(id), [c])
  const blobOf = useCallback((d: VoiceDraft) => c.blobOf(d), [c])

  const sendMany = useCallback<VoiceController['sendMany']>((ids, send) => c.sendMany(ids, send), [c])
  const reorder = useCallback((ids: readonly string[]) => c.reorder(ids), [c])
  const setMode = useCallback((m: VoiceMode) => c.setMode(m), [c])
  const other = snap.active && !active ? snap.active : null

  return {
    state,
    elapsed,
    levels: c.levels,
    hint: snap.hint === origin,
    active: recording(state),
    locked: state.phase === 'locked',
    paused: state.pausedAt !== null,
    dispatch,
    mode: active?.mode ?? 'audio',
    setMode,
    heard: active?.heard ?? '',
    elsewhere: other ? other.label ?? other.sessionId : null,
    drafts,
    sendDraft,
    sendMany,
    reorder,
    discardDraft,
    blobOf,
  }
}

/**
 * Does the chat at `root` own a Ctrl/Cmd+R pressed while `active` has the focus? Only a chat that is
 * ON SCREEN can (QA r2: a chat kept mounted under `display:none` — a hidden dock, a split pane, a
 * background tab of the workspace — swallowed the reload). The focused visible chat does; with the
 * focus in no visible chat (`body`, the sidebar), the first VISIBLE chat in the document does; with
 * none, nobody does and the browser keeps its reload.
 */
export function ownsShortcut(root: HTMLElement, active: Element | null): boolean {
  if (!chatOnScreen(root)) return false
  const focusedChat = active?.closest?.('[data-chat-root]') ?? null
  if (focusedChat && chatOnScreen(focusedChat)) return focusedChat === root
  const first = Array.from(root.ownerDocument.querySelectorAll('[data-chat-root]')).find(chatOnScreen)
  return first === root
}

/**
 * Is this chat actually shown? Connected, the page itself visible, and neither it nor an ancestor
 * `hidden`, `inert`, `display:none` or `visibility:hidden`/`collapse`. Read from computed style
 * (not layout), so it holds in a DOM without layout too.
 */
export function chatOnScreen(el: Element): boolean {
  const doc = el.ownerDocument
  if (!el.isConnected || doc.visibilityState === 'hidden') return false
  const view = doc.defaultView
  for (let n: Element | null = el; n; n = n.parentElement) {
    if (n.hasAttribute('hidden') || n.hasAttribute('inert')) return false
    const cs = view?.getComputedStyle(n)
    if (cs?.display === 'none') return false
    if (n === el && (cs?.visibility === 'hidden' || cs?.visibility === 'collapse')) return false
  }
  return true
}
