/**
 * VoiceMessage — the composer's VOICE MESSAGE control and the bubble that plays one back.
 *
 * Owner-approved design (27/11 flow A + 29/11 placement R): a separate waves button RIGHT NEXT TO
 * Send, orange, so it can never be mistaken for the grey dictation microphone (dictation turns speech
 * into text in the field; this sends the AUDIO). Press and hold records, a padlock appears above the
 * button — drag up to lock, slide left to cancel — and the field turns into a recording bar with the
 * timer and a wave that follows the voice. The sent bubble carries a player (play/pause, progress,
 * duration, speed) and a "Mostrar transcrição" toggle, collapsed by default, like a messenger.
 *
 * Everything here is presentation over `useVoiceRecorder` (devices) and the pure `voiceRecorder.ts` /
 * `voiceMessage.ts`; the geometry reuses `ComposerShell`'s primitives (`ComposerIconButton`,
 * `ComposerSendButton`) rather than restating them.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AudioLines, ChevronLeft, ChevronUp, FileText, Lock, Mic, Pause, Play, Trash2 } from 'lucide-react'
import { ComposerIconButton, ComposerSendButton } from './ComposerShell'
import { CANCEL_PX, LOCK_PX, elapsedMs, formatClock, isApplePlatform, recordShortcutLabel } from '../../lib/voiceRecorder'
import { ConfirmModal } from '../../pages/settings/primitives'
import { nextSpeed, peaksOf, speedLabel, type NoTranscript, type VoiceMessage } from '../../lib/voiceMessage'
import type { VoiceRecorder } from '../../lib/useVoiceRecorder'

const cssVar = (name: string): string =>
  typeof window === 'undefined' ? '' : getComputedStyle(document.documentElement).getPropertyValue(name).trim()

/**
 * A tooltip in the menu surface (bg-card, border, shadow) for the two microphone-ish buttons, so
 * "Ditado" and "Mensagem de voz" are told apart in words. Shown on hover and keyboard focus; `force`
 * shows it on demand (the voice button's short-tap hint, which is also how a phone learns it).
 */
export function ComposerTip({ title, body, align, force, children }: {
  title: string
  body: string
  align: 'start' | 'end'
  force?: boolean
  children: ReactNode
}) {
  return (
    <span className={`ag-composer-tipw${force ? ' ag-composer-tip-force' : ''}`} style={{ position: 'relative', display: 'inline-flex' }}>
      {children}
      <span role="tooltip" className="ag-composer-tip" data-align={align}>
        <b>{title}</b>{body}
      </span>
    </span>
  )
}

/** The voice-message button (placement R: right next to Send). */
export function VoiceMessageButton({ voice, disabled, pt }: {
  voice: VoiceRecorder
  disabled: boolean
  pt: boolean
}) {
  const ref = useRef<HTMLButtonElement>(null)
  const holding = voice.state.phase === 'holding'
  const live = holding || voice.state.phase === 'arming'
  const dx = holding ? Math.max(-CANCEL_PX, Math.min(0, voice.state.dx)) : 0
  const dy = holding ? Math.max(-LOCK_PX, Math.min(0, voice.state.dy)) : 0
  const label = pt ? 'Mensagem de voz' : 'Voice message'
  const keys = recordShortcutLabel(typeof navigator !== 'undefined' && isApplePlatform(navigator.platform ?? '', navigator.userAgent ?? ''))
  return (
    <ComposerTip
      title={label}
      body={voice.hint
        ? (pt ? 'Segure para gravar · arraste ↑ para travar' : 'Hold to record · drag ↑ to lock')
        : (pt
          ? `Segure para gravar, solte para enviar o áudio. Arraste ↑ para travar. Atalho: ${keys} (grava e envia).`
          : `Hold to record, release to send the audio. Drag ↑ to lock. Shortcut: ${keys} (records and sends).`)}
      align="end"
      force={voice.hint}
    >
      <ComposerIconButton
        ref={ref}
        data-voice-button
        aria-label={label}
        aria-pressed={holding}
        disabled={disabled}
        onPointerDown={disabled ? undefined : voice.onPointerDown}
        onKeyDown={disabled ? undefined : voice.onKeyDown}
        onContextMenu={e => e.preventDefault()}
        className="ag-tap-icon ag-voice-button"
        style={{
          position: 'relative',
          touchAction: 'none', userSelect: 'none', WebkitUserSelect: 'none',
          // Never `undefined`: that would drop ComposerIconButton's `transparent` and show the UA's grey.
          ...(live ? { background: 'color-mix(in srgb, var(--accent-red) 14%, transparent)' } : {}),
          color: live ? 'var(--accent-red)' : 'var(--anthropic-orange)',
          transform: holding ? `translate(${dx}px, ${dy}px)` : undefined,
        }}
      >
        {live && (
          <span aria-hidden className="ag-mic-pulse" style={{
            position: 'absolute', inset: 3, borderRadius: 12,
            border: '1.5px solid var(--accent-red)', pointerEvents: 'none',
          }} />
        )}
        {live ? <Mic size={15} /> : <AudioLines size={16} />}
      </ComposerIconButton>
      {holding && <VoiceLockPill anchor={ref} near={-voice.state.dy > LOCK_PX * 0.45} pt={pt} />}
    </ComposerTip>
  )
}

/**
 * The padlock pill: floats ABOVE the whole composer (never over the timer or the cancel hint),
 * centred on the voice button. Fixed-positioned through a portal, measured from the button and the
 * field it sits in.
 */
function VoiceLockPill({ anchor, near, pt }: { anchor: React.RefObject<HTMLButtonElement | null>; near: boolean; pt: boolean }) {
  const pill = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    const btn = anchor.current
    const el = pill.current
    if (!btn || !el) return
    // Measured from where the button STARTED (before the drag moved it).
    const field = btn.closest('[data-composer-field]') as HTMLElement | null
    const b = btn.getBoundingClientRect()
    const cx = b.left + b.width / 2 - (Number.parseFloat(btn.style.transform.match(/translate\((-?[\d.]+)px/)?.[1] ?? '0') || 0)
    const top = (field ?? btn).getBoundingClientRect().top
    setPos({ left: Math.max(4, Math.min(window.innerWidth - el.offsetWidth - 4, cx - el.offsetWidth / 2)), top: top - el.offsetHeight - 8 })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return createPortal(
    <div
      ref={pill}
      data-voice-lock
      aria-label={pt ? 'Arraste para cima para travar' : 'Drag up to lock'}
      className="ag-voice-lock"
      style={{
        position: 'fixed', left: pos?.left ?? -9999, top: pos?.top ?? -9999, zIndex: 1100,
        color: near ? 'var(--anthropic-orange)' : 'var(--text-secondary)',
        borderColor: near ? 'var(--anthropic-orange)' : 'var(--border)',
      }}
    >
      <Lock size={15} />
      <span className="ag-voice-lock-up"><ChevronUp size={14} /></span>
    </div>,
    document.body,
  )
}

/** The live wave: the newest levels, scrolling in from the right; dots where there is no sound yet. */
function LiveWave({ levels }: { levels: React.MutableRefObject<number[]> }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    let raf = 0
    const draw = () => {
      const c = canvas.current
      if (c) {
        const dpr = window.devicePixelRatio || 1
        const w = c.clientWidth
        const h = c.clientHeight
        if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr) }
        const g = c.getContext('2d')
        if (g) {
          g.setTransform(dpr, 0, 0, dpr, 0, 0)
          g.clearRect(0, 0, w, h)
          const lv = levels.current
          const bw = 3, gap = 2
          const n = Math.floor(w / (bw + gap))
          const on = cssVar('--text-secondary')
          const off = cssVar('--text-tertiary')
          for (let i = 0; i < n; i++) {
            const v = lv[lv.length - n + i]
            const x = i * (bw + gap)
            if (v === undefined) { g.fillStyle = off; g.globalAlpha = 0.5; g.fillRect(x, h / 2 - 1, bw, 2); continue }
            const bh = Math.max(2, v * (h - 2))
            g.globalAlpha = 1
            g.fillStyle = on
            g.beginPath()
            g.roundRect(x, (h - bh) / 2, bw, bh, 1.5)
            g.fill()
          }
          g.globalAlpha = 1
        }
      }
      raf = requestAnimationFrame(draw)
    }
    draw()
    return () => cancelAnimationFrame(raf)
  }, [levels])
  return <canvas ref={canvas} aria-hidden data-voice-wave style={{ flex: 1, height: 30, minWidth: 0, display: 'block' }} />
}

/** The field while recording: dot, timer, live wave and — while holding — "slide to cancel". */
export function VoiceRecordBar({ voice, pt, isMobile }: { voice: VoiceRecorder; pt: boolean; isMobile: boolean }) {
  const holding = voice.state.phase === 'holding'
  const cancel = holding ? Math.max(0, -voice.state.dx) : 0
  return (
    <div
      role="status"
      aria-label={pt ? `Gravando mensagem de voz, ${formatClock(voice.elapsed)}` : `Recording a voice message, ${formatClock(voice.elapsed)}`}
      style={{ display: 'flex', alignItems: 'center', gap: isMobile ? 8 : 10, minHeight: 33, padding: '0 6px' }}
    >
      <span aria-hidden className={voice.paused ? undefined : 'ag-voice-recdot'} style={{
        width: 8, height: 8, borderRadius: '50%', background: 'var(--accent-red)', flexShrink: 0,
        opacity: voice.paused ? 0.4 : 1,
      }} />
      <span data-voice-timer style={{ fontVariantNumeric: 'tabular-nums', fontSize: 13, fontWeight: 500, color: 'var(--text-primary)' }}>
        {formatClock(voice.elapsed)}
      </span>
      <LiveWave levels={voice.levels} />
      {holding && (
        <span data-voice-cancel-hint style={{
          display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap', fontSize: 12,
          color: cancel > CANCEL_PX * 0.5 ? 'var(--accent-red)' : 'var(--text-secondary)',
          opacity: Math.max(0.15, 1 - cancel / CANCEL_PX),
        }}>
          <span className="ag-voice-nudge-left" style={{ display: 'inline-flex' }}><ChevronLeft size={13} /></span>
          {pt ? 'Deslize para cancelar' : 'Slide to cancel'}
        </span>
      )}
    </div>
  )
}

/** The toolbar while LOCKED: discard, pause/resume, "Travado", send. */
export function VoiceLockedToolbar({ voice, pt, sending }: { voice: VoiceRecorder; pt: boolean; sending: boolean }) {
  const sendRef = useRef<HTMLDivElement>(null)
  const [asking, setAsking] = useState(false)
  // A keyboard start lands here: the next key the person presses should be able to send.
  useEffect(() => {
    const btn = sendRef.current?.querySelector('button')
    if (btn && document.activeElement?.closest('[data-voice-button]')) btn.focus()
  }, [])
  return (
    <div style={{ display: 'flex', flexWrap: 'nowrap', alignItems: 'center', gap: 6 }}>
      <ComposerIconButton
        className="ag-tap-icon"
        aria-label={pt ? 'Apagar gravação' : 'Delete recording'}
        title={pt ? 'Apagar gravação' : 'Delete recording'}
        onClick={() => {
          if (elapsedMs(voice.state, performance.now()) > 3000) setAsking(true)
          else voice.dispatch({ type: 'discard' })
        }}
        style={{ color: 'var(--accent-red)' }}
      >
        <Trash2 size={15} />
      </ComposerIconButton>
      <ComposerIconButton
        className="ag-tap-icon"
        aria-label={voice.paused ? (pt ? 'Retomar' : 'Resume') : (pt ? 'Pausar' : 'Pause')}
        title={voice.paused ? (pt ? 'Retomar' : 'Resume') : (pt ? 'Pausar' : 'Pause')}
        onClick={() => voice.dispatch(voice.paused ? { type: 'resume', at: performance.now() } : { type: 'pause', at: performance.now() })}
        style={{ color: 'var(--text-tertiary)' }}
      >
        {voice.paused ? <Mic size={15} /> : <Pause size={14} />}
      </ComposerIconButton>
      <span style={{ flex: 1 }} />
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--text-tertiary)', padding: '0 4px', whiteSpace: 'nowrap' }}>
        <Lock size={11} /> {pt ? 'Travado' : 'Locked'}
      </span>
      <div ref={sendRef} style={{ display: 'contents' }}>
        <ComposerSendButton
          onClick={() => voice.dispatch({ type: 'send', at: performance.now() })}
          disabled={sending}
          sending={sending}
          active
          label={pt ? 'Enviar mensagem de voz' : 'Send voice message'}
        />
      </div>
      <ConfirmModal
        open={asking && voice.active}
        title={pt ? 'Apagar áudio' : 'Delete audio'}
        message={pt ? 'Apagar a gravação? Não dá para desfazer.' : 'Delete the recording? This cannot be undone.'}
        confirmLabel={pt ? 'Apagar' : 'Delete'}
        cancelLabel={pt ? 'Cancelar' : 'Cancel'}
        onConfirm={() => { setAsking(false); voice.dispatch({ type: 'discard' }) }}
        onCancel={() => setAsking(false)}
        layer={400}
      />
    </div>
  )
}

// ---- the sent bubble ----------------------------------------------------------------------------

/**
 * The bubble's width — FIXED, so showing the transcription never resizes it (owner 30/11: the sent
 * audio looked squeezed on the phone and only reached a good width once the transcription opened).
 * On a phone it asks for the whole viewport and `maxWidth: 100%` clamps it to the bubble's own
 * ceiling, which is exactly the width a long transcription used to push it to. The old
 * `min(100%, 70vw)` was a percentage of a shrink-to-fit parent: during sizing it counted as `auto`,
 * so the bubble shrank around the player and then the 100% resolved against that shrunken box.
 */
export function voiceBubbleWidth(isMobile: boolean): string | number {
  return isMobile ? 'calc(100vw / var(--ui-zoom, 1))' : 352
}

/** Why a bubble has no transcription, in words. */
export function noTranscriptSentence(missing: NoTranscript, pt: boolean): string {
  switch (missing) {
    case 'short': return pt
      ? 'Áudio muito curto para transcrever. A sessão recebeu só o aviso.'
      : 'Too short to transcribe. The session only received that notice.'
    case 'no-speech': return pt
      ? 'Nenhuma fala foi detectada neste áudio. A sessão recebeu só o aviso.'
      : 'No speech was detected in this audio. The session only received that notice.'
    default: return pt
      ? 'Transcrição indisponível — nem o navegador nem este computador conseguiram transcrever o áudio. A sessão recebeu só o aviso.'
      : 'No transcription — neither the browser nor this computer could transcribe the audio. The session only received that notice.'
  }
}

/** Peaks per audio URL, decoded once per page. */
const peakCache = new Map<string, Promise<number[] | null>>()

function loadPeaks(url: string, n: number): Promise<number[] | null> {
  const key = `${n}:${url}`
  let p = peakCache.get(key)
  if (!p) {
    p = (async () => {
      try {
        const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
        if (!Ctx) return null
        const res = await fetch(url)
        if (!res.ok) return null
        const ctx = new Ctx()
        try {
          const buf = await ctx.decodeAudioData(await res.arrayBuffer())
          return peaksOf(buf.getChannelData(0), n)
        } finally { void ctx.close().catch(() => {}) }
      } catch { return null }
    })()
    peakCache.set(key, p)
  }
  return p
}

/** Only one voice message plays at a time. */
let playingNow: HTMLAudioElement | null = null

/**
 * The body of a voice-message bubble: label, player, meta (position/duration · speed · time) and the
 * transcription toggle. `transcript` null = there was none, said in words when opened.
 */
export function VoiceMessageBody({ message, src, pt, isMobile, stamp, defaultOpen = false }: {
  message: VoiceMessage
  src: string
  pt: boolean
  isMobile: boolean
  stamp?: { label: string; full: string; iso?: string } | null
  defaultOpen?: boolean
}) {
  const bars = isMobile ? 30 : 42
  const [peaks, setPeaks] = useState<number[] | null>(null)
  const [playing, setPlaying] = useState(false)
  const [pos, setPos] = useState(0)
  const [speed, setSpeed] = useState(1)
  const [open, setOpen] = useState(defaultOpen)
  const audio = useRef<HTMLAudioElement | null>(null)
  const dur = Math.max(1, message.durationSec)

  useEffect(() => {
    let alive = true
    // A kept, never uploaded recording plays from a `blob:` URL, which the CSP does not let `fetch` read.
    if (src.startsWith('blob:')) return
    void loadPeaks(src, bars).then(p => { if (alive) setPeaks(p) })
    return () => { alive = false }
  }, [src, bars])

  useEffect(() => () => { audio.current?.pause(); if (playingNow === audio.current) playingNow = null }, [])

  const el = useCallback((): HTMLAudioElement => {
    if (!audio.current) {
      const a = new Audio(src)
      a.preload = 'auto'
      a.ontimeupdate = () => setPos(a.currentTime)
      a.onpause = () => setPlaying(false)
      a.onplay = () => setPlaying(true)
      a.onended = () => { setPlaying(false); setPos(0) }
      audio.current = a
    }
    return audio.current
  }, [src])

  const toggle = () => {
    const a = el()
    if (!a.paused) { a.pause(); return }
    if (playingNow && playingNow !== a) playingNow.pause()
    playingNow = a
    a.playbackRate = speed
    void a.play().catch(() => setPlaying(false))
  }

  const seekTo = (clientX: number, rect: DOMRect) => {
    const f = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
    const a = el()
    a.currentTime = f * dur
    setPos(f * dur)
  }

  const progress = Math.min(1, pos / dur)
  const shape = peaks ?? Array.from({ length: bars }, (_, i) => 0.25 + 0.15 * Math.abs(Math.sin(i * 0.7)))
  const btn = isMobile ? 44 : 34

  return (
    <div data-voice-message style={{ display: 'flex', flexDirection: 'column', gap: 6, width: voiceBubbleWidth(isMobile), maxWidth: '100%' }}>
      <span style={{
        display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 10.5, fontWeight: 700,
        textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--anthropic-orange)',
      }}>
        <AudioLines size={12} /> {pt ? 'Mensagem de voz' : 'Voice message'}
      </span>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
        <button
          type="button"
          onClick={toggle}
          aria-label={playing ? (pt ? 'Pausar' : 'Pause') : (pt ? 'Tocar' : 'Play')}
          style={{
            width: btn, height: btn, borderRadius: '50%', border: 'none', flexShrink: 0, padding: 0,
            background: 'var(--anthropic-orange)', color: '#fff', cursor: 'pointer',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}
        >
          {playing ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" style={{ marginLeft: 2 }} />}
        </button>
        <div
          role="slider"
          tabIndex={0}
          aria-label={pt ? 'Posição do áudio' : 'Audio position'}
          aria-valuemin={0}
          aria-valuemax={Math.round(dur)}
          aria-valuenow={Math.round(pos)}
          aria-valuetext={formatClock(pos * 1000)}
          onPointerDown={e => {
            const rect = e.currentTarget.getBoundingClientRect()
            seekTo(e.clientX, rect)
            const mv = (ev: PointerEvent) => seekTo(ev.clientX, rect)
            const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up) }
            window.addEventListener('pointermove', mv)
            window.addEventListener('pointerup', up)
          }}
          onKeyDown={e => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
            e.preventDefault()
            const a = el()
            const t = Math.max(0, Math.min(dur, a.currentTime + (e.key === 'ArrowRight' ? 2 : -2)))
            a.currentTime = t
            setPos(t)
          }}
          style={{
            flex: 1, height: 30, minWidth: 0, display: 'flex', alignItems: 'center',
            justifyContent: 'space-between', gap: 2, cursor: 'pointer', touchAction: 'none',
          }}
        >
          {shape.map((v, i) => (
            <i key={i} style={{
              flex: 1, minWidth: 2, maxWidth: 4, borderRadius: 2,
              height: Math.max(3, Math.round(v * 26)),
              background: i / shape.length < progress ? 'var(--anthropic-orange)' : 'var(--text-tertiary)',
            }} />
          ))}
        </div>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, color: 'var(--text-tertiary)', fontVariantNumeric: 'tabular-nums' }}>
        <span>{formatClock((pos > 0 ? pos : dur) * 1000)}</span>
        <span style={{ flex: 1 }} />
        <button
          type="button"
          onClick={() => { const s = nextSpeed(speed); setSpeed(s); if (audio.current) audio.current.playbackRate = s }}
          aria-label={pt ? 'Velocidade' : 'Speed'}
          style={{
            border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-secondary)',
            borderRadius: 6, fontSize: 10.5, fontWeight: 600, padding: isMobile ? '6px 9px' : '1px 6px',
            cursor: 'pointer', fontVariantNumeric: 'tabular-nums', fontFamily: 'inherit',
          }}
        >{speedLabel(speed, pt)}</button>
        {stamp && <time dateTime={stamp.iso} title={stamp.full} style={{ fontSize: 10.5, whiteSpace: 'nowrap' }}>{stamp.label}</time>}
      </div>
      <div style={{ height: 1, background: 'var(--border)', margin: '2px 0 0' }} />
      {open && (
        <div data-voice-transcript style={{
          fontSize: 13.5, lineHeight: 1.65,
          color: message.transcript ? 'var(--text-primary)' : 'var(--text-tertiary)',
          fontStyle: message.transcript ? undefined : 'italic',
          overflowWrap: 'anywhere',
        }}>
          {message.transcript ?? noTranscriptSentence(message.missing ?? 'unavailable', pt)}
        </div>
      )}
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        data-voice-transcript-toggle
        style={{
          display: 'inline-flex', alignItems: 'center', gap: 5, border: 'none', background: 'transparent',
          padding: '2px 0', minHeight: isMobile ? 44 : undefined, cursor: 'pointer', alignSelf: 'flex-start',
          color: 'var(--text-secondary)', fontSize: 12, fontFamily: 'inherit',
        }}
      >
        <FileText size={13} /> {open ? (pt ? 'Ocultar transcrição' : 'Hide transcription') : (pt ? 'Mostrar transcrição' : 'Show transcription')}
      </button>
    </div>
  )
}
