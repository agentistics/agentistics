/**
 * useVoiceRecorder — a composer's view of the page's ONE recorder (`voiceController.ts`).
 *
 * It owns no devices. It says which session the composer belongs to, shows that session's recording
 * and drafts, and forwards the gestures. Unmounting (leaving the session) changes NOTHING about a
 * running recording; nothing is ever sent without the person pressing send or letting go.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { IDLE, elapsedMs, isApplePlatform, isRecordShortcut, recording, type RecEvent, type RecState } from './voiceRecorder'
import { draftOf, voiceController, type VoiceController, type VoiceHandlers, type VoiceRecording } from './voiceController'
import type { VoiceDraft } from './voiceStore'

export type { VoiceRecording }

export interface VoiceRecorder {
  state: RecState
  /** Recorded time, refreshed while recording. */
  elapsed: number
  /** Live input levels (0..1), newest last — read by the wave on every frame. */
  levels: React.MutableRefObject<number[]>
  /** A short-tap hint is showing. */
  hint: boolean
  active: boolean
  locked: boolean
  paused: boolean
  dispatch: (e: RecEvent) => void
  /** Pointer handlers for the voice button. */
  onPointerDown: (e: React.PointerEvent<HTMLElement>) => void
  onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => void
  /** This session's recordings kept and not sent. */
  drafts: VoiceDraft[]
  sendDraft: (d: VoiceDraft) => Promise<void>
  discardDraft: (id: string) => Promise<void>
  blobOf: (d: VoiceDraft) => Promise<Blob>
}

export function useVoiceRecorder({ lang, onSend, onNotice, shortcut, origin = 'anon', sessionId = origin, controller }: {
  lang: 'pt' | 'en'
  /** Answer `true` only once delivered: that is when the audio is deleted. */
  onSend: VoiceHandlers['onSend']
  onNotice: (sentence: string) => void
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
  const handlers = useRef<VoiceHandlers>({ lang, onSend, onNotice })
  handlers.current = { lang, onSend, onNotice }

  useEffect(() => c.attach(mine, () => handlers.current), [c, mine])
  // A recording a crash or a reload left behind shows up as soon as a composer is there.
  useEffect(() => { void c.restore().catch(() => {}) }, [c])

  const from = useCallback(() => ({ ...mine, lang: handlers.current.lang }), [mine])
  const dispatch = useCallback((e: RecEvent) => c.dispatch(e, from()), [c, from])

  // The timer, while recording.
  useEffect(() => {
    if (!recording(state)) { setElapsed(0); return }
    const tick = () => setElapsed(elapsedMs(stateRef.current, performance.now()))
    tick()
    const t = setInterval(tick, 200)
    return () => clearInterval(t)
  }, [state])

  // Pointer tracking for the hold — on the window, so a drag off the button still counts.
  const pointerCleanup = useRef<(() => void) | null>(null)
  useEffect(() => () => { pointerCleanup.current?.(); pointerCleanup.current = null }, [])
  const onPointerDown = useCallback((e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || stateRef.current.phase !== 'idle') return
    e.preventDefault()
    const busyElsewhere = c.state().phase !== 'idle'
    dispatch({ type: 'press', x: e.clientX, y: e.clientY })
    if (busyElsewhere) return
    // Ask for the microphone NOW, so the permission prompt (first use) overlaps the hold time.
    void c.openMic()
    c.armSoon(from())
    const move = (ev: PointerEvent) => dispatch({ type: 'move', x: ev.clientX, y: ev.clientY })
    const cleanup = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
    }
    const end = (ev: PointerEvent) => {
      cleanup()
      pointerCleanup.current = null
      c.disarm()
      dispatch(ev.type === 'pointercancel' ? { type: 'interrupt', at: performance.now() } : { type: 'release', at: performance.now() })
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
    pointerCleanup.current?.()
    pointerCleanup.current = cleanup
  }, [c, dispatch, from])

  const onKeyDown = useCallback((e: React.KeyboardEvent<HTMLElement>) => {
    if (e.repeat) return
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault()
      dispatch({ type: 'key', at: performance.now() })
    }
  }, [dispatch])

  // Escape stops into a draft; the page going to the background locks a hold (never sends it).
  // Only the recording's OWN composer listens: Escape on another screen must not destroy audio.
  useEffect(() => {
    if (!recording(state)) return
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); c.stopToDraft('user') } }
    const hide = () => { if (document.visibilityState === 'hidden') dispatch({ type: 'interrupt', at: performance.now() }) }
    const blur = () => dispatch({ type: 'interrupt', at: performance.now() })
    window.addEventListener('keydown', key, true)
    document.addEventListener('visibilitychange', hide)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keydown', key, true)
      document.removeEventListener('visibilitychange', hide)
      window.removeEventListener('blur', blur)
    }
  }, [state, dispatch, c])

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
      if (phase === 'holding' || phase === 'arming') return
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

  return {
    state,
    elapsed,
    levels: c.levels,
    hint: snap.hint === origin,
    active: recording(state),
    locked: state.phase === 'locked',
    paused: state.pausedAt !== null,
    dispatch,
    onPointerDown,
    onKeyDown,
    drafts,
    sendDraft,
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
