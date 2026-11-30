/**
 * useVoiceRecorder — the devices and the clock around the PURE `voiceRecorder.ts` state machine.
 *
 * It owns the microphone stream, the `MediaRecorder`, an `AnalyserNode` for the live wave, and a
 * speech recogniser that transcribes WHILE recording — the same local speech-to-text the dictation
 * button uses (the browser's Web Speech API: `dictation.ts` decides whether it can run). When the
 * recogniser cannot run or hears nothing, the audio still goes and the message says it has no
 * transcription.
 *
 * Every step is `reduce(state, event)` and the EFFECT it names; this file never decides on its own
 * whether something is sent. Unmounting (leaving the session) discards a recording — nothing is ever
 * sent without the person pressing send or letting go.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { dictationLocale, dictationSupport, splitDictation } from './dictation'
import { HOLD_MS, IDLE, elapsedMs, isApplePlatform, isRecordShortcut, micErrorMessage, recording, reduce, type RecEvent, type RecState } from './voiceRecorder'

type Recognition = {
  lang: string; continuous: boolean; interimResults: boolean
  start: () => void; stop: () => void; abort?: () => void
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }> }) => void) | null
  onend: (() => void) | null
  onerror: ((e: { error?: string }) => void) | null
}

export interface VoiceRecording {
  blob: Blob
  mime: string
  durationMs: number
  /** `null` when no transcription could be made. */
  transcript: string | null
}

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
}

const SAMPLE_MS = 50
const TRANSCRIPT_GRACE_MS = 1500

export function useVoiceRecorder({ lang, onSend, onNotice, shortcut }: {
  lang: 'pt' | 'en'
  onSend: (rec: VoiceRecording) => void
  onNotice: (sentence: string) => void
  /**
   * CHAT.AUDIO-R2: Ctrl+R (Cmd+R on Apple) starts a hands-free recording and stops (sends) it.
   * `root` is the chat it belongs to; `enabled` false still swallows the key inside the chat (a
   * reload there would throw the draft away) but says why nothing started.
   */
  shortcut?: { root: React.RefObject<HTMLElement | null>; enabled: boolean }
}): VoiceRecorder {
  const pt = lang === 'pt'
  const [state, setState] = useState<RecState>(IDLE)
  const stateRef = useRef<RecState>(IDLE)
  const [elapsed, setElapsed] = useState(0)
  const [hint, setHint] = useState(false)
  const levels = useRef<number[]>([])
  const io = useRef<{
    stream: MediaStream | null
    recorder: MediaRecorder | null
    chunks: Blob[]
    ctx: AudioContext | null
    analyser: AnalyserNode | null
    buf: Uint8Array | null
    sampler: ReturnType<typeof setInterval> | null
    recog: Recognition | null
    heard: string[]
    recogDone: Promise<void> | null
    armTimer: ReturnType<typeof setTimeout> | null
    opening: Promise<boolean> | null
  }>({ stream: null, recorder: null, chunks: [], ctx: null, analyser: null, buf: null, sampler: null, recog: null, heard: [], recogDone: null, armTimer: null, opening: null })
  const onSendRef = useRef(onSend); onSendRef.current = onSend
  const onNoticeRef = useRef(onNotice); onNoticeRef.current = onNotice
  const canTranscribe = useMemo(
    () => dictationSupport(typeof window === 'undefined' ? undefined : (window as never), lang).state === 'ready',
    [lang],
  )

  const release = useCallback(() => {
    const r = io.current
    if (r.armTimer) { clearTimeout(r.armTimer); r.armTimer = null }
    if (r.sampler) { clearInterval(r.sampler); r.sampler = null }
    if (r.recog) { r.recog.onresult = null; r.recog.onend = null; r.recog.onerror = null; try { (r.recog.abort ?? r.recog.stop).call(r.recog) } catch { /* ended */ } r.recog = null }
    r.stream?.getTracks().forEach(t => t.stop())
    r.stream = null
    void r.ctx?.close().catch(() => {})
    r.ctx = null; r.analyser = null; r.buf = null
    r.opening = null
  }, [])

  /** Ask for the microphone. Resolves `false` (and says why) when it cannot be had. */
  const openMic = useCallback((): Promise<boolean> => {
    const r = io.current
    if (r.stream) return Promise.resolve(true)
    if (r.opening) return r.opening
    r.opening = (async () => {
      if (typeof window === 'undefined' || !window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        onNoticeRef.current(micErrorMessage('insecure', pt)); return false
      }
      if (typeof MediaRecorder === 'undefined') { onNoticeRef.current(micErrorMessage('no-recorder', pt)); return false }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
        // A tap (or a cancel) finished while the browser was still asking: let the device go at once.
        if (stateRef.current.phase === 'idle') { stream.getTracks().forEach(t => t.stop()); return false }
        r.stream = stream
        try {
          const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
          if (Ctx) {
            const ctx = new Ctx()
            const analyser = ctx.createAnalyser()
            analyser.fftSize = 1024
            ctx.createMediaStreamSource(stream).connect(analyser)
            r.ctx = ctx; r.analyser = analyser; r.buf = new Uint8Array(analyser.fftSize)
          }
        } catch { /* no wave; the recording still works */ }
        return true
      } catch (err) {
        onNoticeRef.current(micErrorMessage((err as { name?: string })?.name ?? '', pt))
        return false
      } finally {
        r.opening = null
      }
    })()
    return r.opening
  }, [pt])

  const level = useCallback((): number => {
    const r = io.current
    if (!r.analyser || !r.buf) return 0.08
    r.analyser.getByteTimeDomainData(r.buf as Uint8Array<ArrayBuffer>)
    let sum = 0
    for (const v of r.buf) { const d = (v - 128) / 128; sum += d * d }
    return Math.min(1, Math.sqrt(sum / r.buf.length) * 5)
  }, [])

  const startTranscript = useCallback(() => {
    const r = io.current
    r.heard = []
    r.recogDone = null
    if (!canTranscribe) return
    const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition }
    const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition
    if (!Ctor) return
    try {
      const rec = new Ctor()
      rec.lang = dictationLocale(lang)
      rec.continuous = true
      rec.interimResults = false
      let resolveDone: () => void = () => {}
      r.recogDone = new Promise<void>(res => { resolveDone = res })
      rec.onresult = e => { const { final } = splitDictation(e as never); if (final !== '') r.heard.push(final) }
      rec.onend = () => { resolveDone() }
      rec.onerror = () => { resolveDone() }
      rec.start()
      r.recog = rec
    } catch { r.recog = null; r.recogDone = null }
  }, [canTranscribe, lang])

  const startRecording = useCallback(async () => {
    const ok = await openMic()
    const r = io.current
    // The press may have ended (or been cancelled) while the permission prompt was up.
    if (!ok) { stateRef.current = IDLE; setState(IDLE); release(); return }
    if (!recording(stateRef.current) || !r.stream) { release(); return }
    try {
      const rec = new MediaRecorder(r.stream)
      r.chunks = []
      rec.ondataavailable = ev => { if (ev.data.size > 0) r.chunks.push(ev.data) }
      rec.start(250)
      r.recorder = rec
    } catch {
      onNoticeRef.current(micErrorMessage('no-recorder', pt))
      stateRef.current = IDLE; setState(IDLE); release(); return
    }
    levels.current = []
    r.sampler = setInterval(() => {
      if (stateRef.current.pausedAt !== null) return
      levels.current.push(level())
      if (levels.current.length > 600) levels.current.splice(0, levels.current.length - 600)
    }, SAMPLE_MS)
    startTranscript()
  }, [openMic, release, level, startTranscript, pt])

  const finish = useCallback(async (send: boolean, durationMs: number) => {
    const r = io.current
    const recorder = r.recorder
    r.recorder = null
    if (r.sampler) { clearInterval(r.sampler); r.sampler = null }
    if (!send || !recorder) {
      try { if (recorder && recorder.state !== 'inactive') recorder.stop() } catch { /* ended */ }
      release(); return
    }
    const stopped = new Promise<void>(res => { recorder.onstop = () => res() })
    try { recorder.stop() } catch { /* ended */ }
    // The recogniser keeps its last phrase until it is stopped: stop it and give it a moment.
    const recog = r.recog
    const done = r.recogDone
    if (recog) { try { recog.stop() } catch { /* ended */ } }
    await Promise.all([
      stopped,
      done ? Promise.race([done, new Promise<void>(res => setTimeout(res, TRANSCRIPT_GRACE_MS))]) : Promise.resolve(),
    ])
    const mime = recorder.mimeType || 'audio/webm'
    const blob = new Blob(r.chunks, { type: mime })
    const transcript = r.heard.length > 0 ? r.heard.join(' ') : null
    r.chunks = []
    release()
    if (blob.size === 0) { onNoticeRef.current(pt ? 'Nada foi gravado.' : 'Nothing was recorded.'); return }
    onSendRef.current({ blob, mime, durationMs, transcript })
  }, [release, pt])

  const dispatch = useCallback((e: RecEvent) => {
    const before = stateRef.current
    const { state: next, effect } = reduce(before, e)
    stateRef.current = next
    if (next !== before) setState(next)
    const r = io.current
    switch (effect) {
      case 'start': setHint(false); void startRecording(); break
      case 'send': void finish(true, elapsedMs(before, 'at' in e ? e.at : performance.now())); break
      case 'cancel': void finish(false, 0); onNoticeRef.current(pt ? 'Gravação descartada.' : 'Recording discarded.'); break
      case 'too-short': void finish(false, 0); onNoticeRef.current(pt ? 'Áudio curto demais — segure por pelo menos 1 segundo.' : 'Too short — hold for at least a second.'); break
      case 'hint': setHint(true); release(); break
      case 'pause': try { r.recorder?.pause() } catch { /* ignore */ } break
      case 'resume': try { r.recorder?.resume() } catch { /* ignore */ } break
      default: break
    }
  }, [startRecording, finish, release, pt])

  // The hint goes away by itself.
  useEffect(() => {
    if (!hint) return
    const t = setTimeout(() => setHint(false), 2200)
    return () => clearTimeout(t)
  }, [hint])

  // The timer, while recording.
  useEffect(() => {
    if (!recording(state)) { setElapsed(0); return }
    const tick = () => setElapsed(elapsedMs(stateRef.current, performance.now()))
    tick()
    const t = setInterval(tick, 200)
    return () => clearInterval(t)
  }, [state])

  // Pointer tracking for the hold — on the window, so a drag off the button still counts.
  const onPointerDown = useCallback((e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || stateRef.current.phase !== 'idle') return
    e.preventDefault()
    setHint(false)
    dispatch({ type: 'press', x: e.clientX, y: e.clientY })
    // Ask for the microphone NOW, so the permission prompt (first use) overlaps the hold time.
    void openMic()
    const r = io.current
    r.armTimer = setTimeout(() => { r.armTimer = null; dispatch({ type: 'arm', at: performance.now() }) }, HOLD_MS)
    const move = (ev: PointerEvent) => dispatch({ type: 'move', x: ev.clientX, y: ev.clientY })
    const end = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      if (r.armTimer) { clearTimeout(r.armTimer); r.armTimer = null }
      dispatch(ev.type === 'pointercancel' ? { type: 'interrupt', at: performance.now() } : { type: 'release', at: performance.now() })
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
  }, [dispatch, openMic])

  const onKeyDown = useCallback((e: React.KeyboardEvent<HTMLElement>) => {
    if (e.repeat) return
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault()
      dispatch({ type: 'key', at: performance.now() })
    }
  }, [dispatch])

  // Escape discards; the page going to the background locks a held recording (never sends it).
  useEffect(() => {
    if (!recording(state)) return
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); dispatch({ type: 'discard' }) } }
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
  }, [state, dispatch])

  // Ctrl+R / Cmd+R. Several chats can be on screen (split view, the Nay dock): the one holding the
  // focus owns the key; with the focus in no chat, the FIRST chat in the page does. Outside every
  // chat the browser keeps its reload (`ownsShortcut`).
  const shortcutRef = useRef(shortcut); shortcutRef.current = shortcut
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
        onNoticeRef.current(pt ? 'Esta sessão não está aceitando mensagens agora.' : 'This session is not taking messages right now.')
        return
      }
      dispatch({ type: 'key', at: performance.now() })
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [hasShortcut, dispatch, pt])

  // Leaving the session throws an unsent recording away — it is never sent behind the person's back.
  useEffect(() => () => {
    const r = io.current
    try { if (r.recorder && r.recorder.state !== 'inactive') r.recorder.stop() } catch { /* ended */ }
    r.recorder = null
    release()
  }, [release])

  return {
    state,
    elapsed,
    levels,
    hint,
    active: recording(state),
    locked: state.phase === 'locked',
    paused: state.pausedAt !== null,
    dispatch,
    onPointerDown,
    onKeyDown,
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
