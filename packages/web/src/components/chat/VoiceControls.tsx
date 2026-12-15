/**
 * VoiceControls — the composer's ONE voice control (owner 03/12, prototype r4 "C"): a microphone
 * beside Send. A tap records; the "Vira: Texto / Áudio" switch says what the recording becomes and
 * can be changed while speaking; the live transcription is on screen where the browser gives one.
 * While recording there are two ways to finish: "+" puts it in the draft (several can be gathered;
 * the composer's Send sends everything) and Send sends it at once. Trash (or Escape) discards.
 *
 * Presentation over `useVoiceRecorder`; the geometry reuses `ComposerShell`'s primitives.
 */

import { useEffect, useRef, useState } from 'react'
import { AudioLines, Mic, Pause, Plus, Trash2, Type } from 'lucide-react'
import { ComposerIconButton, ComposerSendButton } from './ComposerShell'
import { ComposerTip, LiveWave } from './VoicePresentation'
import { ConfirmModal } from '../../pages/settings/primitives'
import { elapsedMs, formatClock, isApplePlatform, recordShortcutLabel } from '../../lib/voiceRecorder'
import type { VoiceRecorder, VoiceMode } from '../../lib/voiceTypes'
import { enterSends } from '../../lib/composerEnter'
import { chatOnScreen } from '../../lib/chatOnScreen'

export function VoiceButton({ voice, disabled, pt }: { voice: VoiceRecorder; disabled: boolean; pt: boolean }) {
  const label = pt ? 'Voz: ditado ou áudio' : 'Voice: dictation or audio'
  const keys = recordShortcutLabel(typeof navigator !== 'undefined' && isApplePlatform(navigator.platform ?? '', navigator.userAgent ?? ''))
  const busy = voice.elsewhere !== null
  const why = busy
    ? (pt ? `Gravando em ${voice.elsewhere} · o microfone volta quando você encerrar` : `Recording in ${voice.elsewhere} · the microphone returns when you finish`)
    : null
  return (
    <ComposerTip
      title={pt ? 'Voz' : 'Voice'}
      body={why ?? (pt
        ? `Toque e fale. Durante a gravação, escolha se vira texto ou áudio. Atalho: ${keys}.`
        : `Tap and speak. While recording, choose whether it becomes text or audio. Shortcut: ${keys}.`)}
      align="end"
    >
      <ComposerIconButton data-agx-write
        data-voice-button
        aria-label={label}
        title={why ?? undefined}
        disabled={disabled || busy}
        onClick={() => voice.dispatch({ type: 'key', at: performance.now() })}
        className="ag-tap-icon ag-voice-button"
        style={{ color: 'var(--anthropic-orange)', opacity: disabled || busy ? 0.4 : 1 }}
      >
        <Mic size={16} />
      </ComposerIconButton>
    </ComposerTip>
  )
}

/** The composer's note while another conversation holds the microphone. */
export function VoiceElsewhereNote({ voice, pt }: { voice: VoiceRecorder; pt: boolean }) {
  if (voice.elsewhere === null) return null
  return (
    <div role="status" data-voice-elsewhere className="ag-voice-note" style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
      <span aria-hidden className="ag-voice-recdot" style={dotStyle} />
      <span>{pt
        ? `Gravando em ${voice.elsewhere} · o microfone volta quando você encerrar`
        : `Recording in ${voice.elsewhere} · the microphone returns when you finish`}</span>
    </div>
  )
}

const dotStyle = { width: 8, height: 8, borderRadius: '50%', background: 'var(--accent-red)', flexShrink: 0 } as const

/** The field while recording: timer and live wave, the words heard so far, and what they become. */
export function VoiceRecordBar({ voice, pt }: { voice: VoiceRecorder; pt: boolean }) {
  const text = voice.mode === 'text'
  return (
    <div>
      <div
        role="status"
        aria-label={pt ? `Gravando, ${formatClock(voice.elapsed)}` : `Recording, ${formatClock(voice.elapsed)}`}
        style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 33, padding: '0 6px' }}
      >
        <span aria-hidden className={voice.paused ? undefined : 'ag-voice-recdot'} style={{ ...dotStyle, opacity: voice.paused ? 0.4 : 1 }} />
        <span data-voice-timer style={{ fontVariantNumeric: 'tabular-nums', fontSize: 13, fontWeight: 500, color: 'var(--text-primary)' }}>
          {formatClock(voice.elapsed)}
        </span>
        <LiveWave levels={voice.levels} />
      </div>
      {voice.heard !== '' && (
        <div data-voice-heard style={{ padding: '4px 6px', fontSize: 13.5, lineHeight: 1.5, color: 'var(--text-primary)', overflowWrap: 'anywhere', maxHeight: 'calc(20vh / var(--ui-zoom, 1))', overflowY: 'auto' }}>
          {voice.heard}<span aria-hidden className="ag-voice-caret" />
        </div>
      )}
      <div className="ag-voice-note">
        {text
          ? (pt ? 'Vai virar texto no campo' : 'Will become text in the field')
          : (pt ? 'Vai como áudio · a transcrição vai junto' : 'Goes as audio · the transcription goes with it')}
      </div>
    </div>
  )
}

function ModeSwitch({ voice, pt, isMobile, textOnly = false }: { voice: VoiceRecorder; pt: boolean; isMobile: boolean; textOnly?: boolean }) {
  const mode = textOnly ? 'text' : voice.mode
  const option = (id: VoiceMode, label: string, icon: React.ReactNode) => (
    <button data-agx-write
      type="button"
      role="radio"
      aria-checked={mode === id}
      tabIndex={mode === id ? 0 : -1}
      disabled={textOnly && id === 'audio'}
      data-voice-mode={id}
      className="ag-voice-seg-option"
      onClick={() => voice.setMode(id)}
    >
      {icon} {label}
    </button>
  )
  return (
    <div
      role="radiogroup"
      aria-label={pt ? 'A gravação vira' : 'The recording becomes'}
      title={textOnly ? (pt ? 'Respostas usam texto' : 'Answers use text') : undefined}
      className="ag-voice-seg"
      onKeyDown={e => {
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return
        e.preventDefault()
        if (textOnly) return
        const next: VoiceMode = voice.mode === 'text' ? 'audio' : 'text'
        voice.setMode(next)
        e.currentTarget.querySelector<HTMLButtonElement>(`[data-voice-mode="${next}"]`)?.focus()
      }}
    >
      {!isMobile && <span aria-hidden className="ag-voice-seg-label">{pt ? 'Vira' : 'Becomes'}</span>}
      {option('text', pt ? 'Texto' : 'Text', <Type size={13} />)}
      {option('audio', pt ? 'Áudio' : 'Audio', <AudioLines size={13} />)}
    </div>
  )
}

/**
 * May Enter on `target` send the recording? A control on screen keeps its own Enter (Delete, Pause,
 * "+", Send itself, anything elsewhere on the page); the mode switch has none, and the composer's own
 * text fields would otherwise send the message WITHOUT the recording.
 */
function enterIsFree(bar: Element, target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return true
  const control = target.closest('button, a, input, textarea, select, [contenteditable="true"], [role="button"], [role="menuitem"], [role="dialog"]')
  if (!control || !chatOnScreen(control)) return true
  if (control.getAttribute('role') === 'radio') return bar.contains(control)
  const chat = bar.closest('[data-chat-root]')
  return control.tagName === 'TEXTAREA' && chat !== null && chat.contains(control)
}

/**
 * The toolbar while recording. Dialog answers keep both actions and the switch, locked to Text.
 */
export function VoiceRecordToolbar({ voice, pt, sending, isMobile = false, textOnly = false }: {
  voice: VoiceRecorder; pt: boolean; sending: boolean; isMobile?: boolean; textOnly?: boolean
}) {
  const sendRef = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const [asking, setAsking] = useState(false)
  const voiceRef = useRef(voice); voiceRef.current = voice
  const askingRef = useRef(asking); askingRef.current = asking

  const discard = () => {
    const v = voiceRef.current
    if (elapsedMs(v.state, performance.now()) > 3000) setAsking(true)
    else v.dispatch({ type: 'discard' })
  }
  const discardRef = useRef(discard); discardRef.current = discard

  // A keyboard start lands here: the next key the person presses should be able to send.
  useEffect(() => {
    const btn = sendRef.current?.querySelector('button')
    if (btn && (document.activeElement === document.body || document.activeElement === null)) btn.focus()
  }, [])
  // Only the recording's OWN composer draws this: Escape on another screen must not destroy audio.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || askingRef.current) return
      e.preventDefault()
      e.stopPropagation()
      discardRef.current()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [])
  useEffect(() => { if (textOnly) voiceRef.current.setMode('text') }, [textOnly])

  const at = () => performance.now()
  const text = textOnly || voice.mode === 'text'
  const finish = (type: 'send' | 'add') => {
    if (textOnly) voice.setMode('text')
    voice.dispatch({ type, at: at() })
  }

  // ENTER IS THE SEND BUTTON while recording (owner 04/12): the field is hidden, so the key is taken
  // here, through the same `finish`. Shift+Enter and an IME composition are left alone.
  const enterRef = useRef((_: KeyboardEvent) => {})
  enterRef.current = e => {
    const bar = barRef.current
    if (!bar || askingRef.current || sending || e.repeat || !chatOnScreen(bar)) return
    if (!enterSends({ key: e.key, shiftKey: e.shiftKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey, isComposing: e.isComposing, keyCode: e.keyCode, isMobile: false })) return
    if (!enterIsFree(bar, e.target)) return
    e.preventDefault()
    e.stopPropagation()
    finish('send')
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => enterRef.current(e)
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [])

  const addLabel = text
    ? (pt ? 'Pôr o texto no campo' : 'Put the text in the field')
    : (pt ? 'Adicionar ao rascunho' : 'Add to the draft')
  const pauseLabel = voice.paused ? (pt ? 'Retomar' : 'Resume') : (pt ? 'Pausar' : 'Pause')
  return (
    <div ref={barRef} style={{ display: 'flex', flexWrap: 'nowrap', alignItems: 'center', gap: 6 }}>
      <ComposerIconButton data-agx-write
        className="ag-tap-icon"
        aria-label={pt ? 'Apagar gravação' : 'Delete recording'}
        title={pt ? 'Apagar gravação (Esc)' : 'Delete recording (Esc)'}
        onClick={discard}
        style={{ color: 'var(--accent-red)' }}
      >
        <Trash2 size={15} />
      </ComposerIconButton>
      <ComposerIconButton data-agx-write
        className="ag-tap-icon"
        aria-label={pauseLabel}
        title={pauseLabel}
        onClick={() => voice.dispatch(voice.paused ? { type: 'resume', at: at() } : { type: 'pause', at: at() })}
        style={{ color: 'var(--text-tertiary)' }}
      >
        {voice.paused ? <Mic size={15} /> : <Pause size={14} />}
      </ComposerIconButton>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
        <ModeSwitch voice={voice} pt={pt} isMobile={isMobile} textOnly={textOnly} />
        {textOnly && <span style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>{pt ? 'Respostas usam texto' : 'Answers use text'}</span>}
      </div>
      <span style={{ flex: 1 }} />
      <ComposerIconButton data-agx-write
        className="ag-tap-icon"
        data-voice-add
        aria-label={addLabel}
        title={addLabel}
        onClick={() => finish('add')}
        style={{ border: '1px solid var(--border)', color: 'var(--text-primary)' }}
      >
        <Plus size={16} />
      </ComposerIconButton>
      <div ref={sendRef} style={{ display: 'contents' }}>
        <ComposerSendButton
          onClick={() => finish('send')}
          disabled={sending}
          sending={sending}
          active
          label={text ? (pt ? 'Enviar o texto' : 'Send the text') : (pt ? 'Enviar mensagem de voz' : 'Send voice message')}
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
