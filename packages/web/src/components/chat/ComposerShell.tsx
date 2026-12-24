/**
 * ComposerShell — the PRESENTATION of the session chat's composer, shared.
 *
 * Extracted from `SessionChat.tsx` so a second composer (the Agentask comment field) wears exactly
 * the same box: the rounded `--bg-input` field, the attachments row INSIDE it (64px thumbnails and
 * file chips), the toolbar row under the text, and the three controls both composers have — attach,
 * microphone and send. Nothing here owns state or behaviour: values, uploads, dictation and sending
 * stay with the caller, which passes them in. Every style below is moved verbatim from SessionChat,
 * so the session chat looks and behaves as it did.
 */

import { forwardRef, useLayoutEffect, useRef, type ButtonHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from 'react'
import { Loader, Mic, Paperclip, Send, X } from 'lucide-react'

/** The box: field column + attachments + text + toolbar. `hidden` keeps the caller's reopen state. */
export function ComposerShell({ hidden, dimmed, recording, focused, children }: {
  /** The field holds the caret and the caller wants it said: an accent border (the New session box). */
  focused?: boolean
  hidden?: boolean
  dimmed?: boolean
  /** A voice message is being recorded: the field's border turns red (see `VoiceMessage.tsx`). */
  recording?: boolean
  children: ReactNode
}) {
  return (
    <div data-composer-field style={{
      // NEVER hidden while the field has the caret — the caller decides (`showReopen`).
      display: hidden ? 'none' : 'flex',
      // A COLUMN: the text gets the whole width, the controls sit under it.
      flexDirection: 'column', alignItems: 'stretch', gap: 2,
      // THE FIELD. A rounded, bordered, inset box — the shape a person recognises as somewhere to type.
      background: 'var(--bg-input)',
      border: recording ? '1px solid color-mix(in srgb, var(--accent-red) 45%, var(--border))' : focused ? '1px solid var(--anthropic-orange)' : '1px solid var(--border)',
      boxShadow: focused && !recording ? '0 0 0 3px color-mix(in srgb, var(--anthropic-orange) 16%, transparent)' : undefined,
      borderRadius: 14,
      padding: '5px 6px 5px 8px',
      opacity: dimmed ? 0.55 : 1,
      transition: 'border-color 0.15s',
    }}>
      {children}
    </div>
  )
}

/** The controls, on their own line under the text. */
export function ComposerToolbar({ hidden, children }: { hidden?: boolean; children: ReactNode }) {
  return <div style={{ display: hidden ? 'none' : 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>{children}</div>
}

export interface ComposerAttachment { path: string; name: string }

/**
 * THE ATTACHMENTS LIVE INSIDE THE FIELD — its first row, above the text. Images are the same square
 * the sent message wears; anything else is a chip with the name.
 */
export function ComposerAttachments({ items, pt, isImage, imageSrc, onOpenImage, onRemove }: {
  items: readonly ComposerAttachment[]
  pt: boolean
  isImage: (path: string) => boolean
  imageSrc: (path: string) => string
  onOpenImage: (path: string) => void
  onRemove: (path: string) => void
}) {
  if (items.length === 0) return null
  return (
    <div
      aria-label={pt ? 'Anexos desta mensagem' : 'Attachments for this message'}
      title={pt
        ? 'Gravados nesta máquina; o caminho vai na mensagem'
        : 'Stored on this machine; the path goes in the message'}
      style={{ display: 'flex', flexWrap: 'wrap', gap: 8, padding: '6px 4px 4px' }}
    >
      {items.map(a => isImage(a.path) ? (
        <span key={a.path} title={a.name} style={{
          position: 'relative', display: 'block', width: 64, height: 64,
          borderRadius: 10, overflow: 'hidden', flexShrink: 0,
          border: '1px solid var(--border)', background: 'var(--bg-elevated)',
        }}>
          {/* The picture OPENS. A button, reachable by keyboard, and a SIBLING of the remove
              control rather than its parent — a button inside a button is invalid. */}
          <button
            type="button"
            onClick={() => onOpenImage(a.path)}
            aria-label={pt ? `Ver ${a.name}` : `View ${a.name}`}
            style={{
              display: 'block', width: '100%', height: '100%', padding: 0,
              border: 'none', background: 'transparent', cursor: 'zoom-in',
            }}
          >
            <img src={imageSrc(a.path)} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
          </button>
          <button data-agx-write
            type="button"
            onClick={() => onRemove(a.path)}
            aria-label={pt ? `Remover ${a.name}` : `Remove ${a.name}`}
            title={pt ? 'Remover' : 'Remove'}
            className="ag-tap-icon"
            style={{
              position: 'absolute', top: 4, right: 4,
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              width: 18, height: 18, borderRadius: '50%', padding: 0,
              border: '1px solid rgba(255,255,255,0.25)',
              background: 'rgba(0,0,0,0.7)', color: '#fff', cursor: 'pointer',
            }}
          >
            <X size={11} />
          </button>
        </span>
      ) : (
        <span key={a.path} title={a.path} style={{
          display: 'inline-flex', alignItems: 'center', gap: 6, maxWidth: '100%',
          height: 32, padding: '0 8px', borderRadius: 10, minWidth: 0, alignSelf: 'flex-end',
          background: 'var(--bg-elevated)', border: '1px solid var(--border)',
          fontSize: 11.5, color: 'var(--text-secondary)',
        }}>
          <Paperclip size={11} style={{ flexShrink: 0 }} />
          <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.name}</span>
          <button data-agx-write
            type="button"
            onClick={() => onRemove(a.path)}
            aria-label={pt ? `Remover ${a.name}` : `Remove ${a.name}`}
            className="ag-tap-icon"
            style={{
              display: 'flex', border: 'none', background: 'transparent', padding: 0,
              color: 'var(--text-tertiary)', cursor: 'pointer', flexShrink: 0,
            }}
          >
            <X size={11} />
          </button>
        </span>
      ))}
    </div>
  )
}

/** Bare toolbar icon shared by attach and task registration. */
export const ComposerIconButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement>>(function ComposerIconButton({ style, className, ...props }, ref) {
  return <button {...props} ref={ref} type="button" className={`ag-composer-icon ${className ?? ''}`} style={{
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    width: 34, height: 34, borderRadius: 9, border: 'none', flexShrink: 0,
    background: 'transparent',
    cursor: props.disabled ? 'default' : 'pointer', ...style,
  }} />
})

export function ComposerAttachButton({ onClick, disabled, uploading, label }: {
  onClick: () => void; disabled: boolean; uploading: boolean; label: string
}) {
  return (
    <ComposerIconButton data-agx-write
      type="button"
      onClick={onClick}
      disabled={disabled || uploading}
      aria-label={label}
      title={label}
    >
      {uploading ? <Loader size={15} className="ag-working-spin" /> : <Paperclip size={15} />}
    </ComposerIconButton>
  )
}

export function ComposerMicButton({ onClick, disabled, listening, label, untitled, size = 34 }: {
  onClick: () => void; disabled: boolean; listening: boolean; label: string
  /** Side in px; a touch layout passes 44. */
  size?: number
  /** A richer tooltip (`ComposerTip`) wraps the button, so the native title would repeat it. */
  untitled?: boolean
}) {
  return (
    <button data-agx-write
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={listening}
      aria-label={label}
      title={untitled ? undefined : label}
      style={{
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        width: size, height: size, borderRadius: 9, border: 'none', flexShrink: 0,
        background: listening ? 'color-mix(in srgb, var(--accent-red) 14%, transparent)' : 'transparent',
        color: listening ? 'var(--accent-red)' : 'var(--text-tertiary)',
        cursor: disabled ? 'default' : 'pointer',
      }}
    >
      {/* PULSING WHILE IT LISTENS: the ring is the state, a tint alone looks like a dead button. */}
      <span style={{ position: 'relative', display: 'flex' }}>
        {listening && (
          <span
            aria-hidden
            className="ag-mic-pulse"
            style={{
              position: 'absolute', inset: -5, borderRadius: 12,
              border: '1.5px solid var(--accent-red)', pointerEvents: 'none',
            }}
          />
        )}
        <Mic size={15} />
      </span>
    </button>
  )
}

export function ComposerSendButton({ onClick, disabled, sending, active, label }: {
  onClick: () => void
  /** The button cannot be pressed. */
  disabled: boolean
  sending: boolean
  /** Something to send and permission to send it — the orange state. */
  active: boolean
  label: string
}) {
  return (
    <button data-agx-write
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      style={{
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        width: 34, height: 34, borderRadius: 9, border: 'none', flexShrink: 0,
        background: active ? 'var(--anthropic-orange)' : 'transparent',
        color: active ? '#fff' : 'var(--text-tertiary)',
        cursor: active ? 'pointer' : 'default',
      }}
    >
      {sending ? <Loader size={15} className="ag-working-spin" /> : <Send size={15} />}
    </button>
  )
}

/** The textarea's own typography — one place, so the two composers type in the same voice. */
export const composerFieldStyle = {
  width: '100%', display: 'block', boxSizing: 'border-box' as const,
  resize: 'none' as const, border: 'none', outline: 'none', background: 'transparent',
  caretColor: 'var(--anthropic-orange)', fontFamily: 'inherit', fontSize: 13.5,
  lineHeight: 1.5, overflowY: 'auto' as const, padding: '6px 6px',
}

/**
 * Grow a composer field with its text up to `max`, and show its scrollbar ONLY past `max`.
 * `scrollHeight` is rounded, so a field left at `overflowY: auto` can be a fraction of a pixel
 * short of its content and draw a scrollbar while empty (owner, 2026-10-30). Written straight to the
 * element: the style objects keep `overflowY: 'auto'` as a constant, which React never rewrites.
 */
export function fitComposerField(el: HTMLTextAreaElement, max: number): boolean {
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, max)}px`
  const overflows = el.scrollHeight > max + 1
  el.style.overflowY = overflows ? 'auto' : 'hidden'
  return overflows
}

/**
 * A REPLY FIELD between two quotes — the composer's own field, smaller in nothing: same typography,
 * same padding, and it grows with what is written up to `maxHeight`, then scrolls. A reply to
 * several passages is `[quote 1] reply 1 [quote 2] reply 2 …`, and each reply is one of these.
 */
export const ComposerSegmentField = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement> & {
  value: string
  maxHeight: number
  isMobile?: boolean
}>(function ComposerSegmentField({ value, maxHeight, isMobile, style, ...rest }, ref) {
  const own = useRef<HTMLTextAreaElement | null>(null)
  useLayoutEffect(() => {
    const el = own.current
    if (!el) return
    fitComposerField(el, maxHeight)
  }, [value, maxHeight])
  return (
    <textarea
      {...rest}
      ref={el => {
        own.current = el
        if (typeof ref === 'function') ref(el)
        else if (ref) ref.current = el
      }}
      value={value}
      rows={1}
      style={{
        ...composerFieldStyle,
        color: 'var(--text-primary)',
        fontSize: isMobile ? 16 : composerFieldStyle.fontSize,
        maxHeight,
        userSelect: 'text', WebkitUserSelect: 'text',
        ...style,
      }}
    />
  )
})
