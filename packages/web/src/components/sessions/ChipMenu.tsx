/**
 * ChipMenu — the control row's chips and what they open (NOVA-SESSAO, option A).
 *
 * The New session screen is the chat composer's cousin: one row of chips under the message, each
 * showing the value already chosen and opening a small list. Two pieces live here so every chip
 * (assistant, model, effort, permissions, folder) opens the same way:
 *
 * - `ChipButton` wears the composer's own control look (`.ag-composer-task-control`, 32px, 44px on a
 *   phone) and says WHICH chip is open — a border in the brand colour, never an underline.
 * - `ChipMenu` is the popover. On a desktop it is a fixed-position panel portalled to `body`, because
 *   the modal clips its own overflow and the assistant list is taller than the space under the row;
 *   it opens upward when there is more room above. On a phone it is a `BottomSheet`, the sheet the
 *   product already uses everywhere. Escape belongs to the CALLER (`useEscapeOwner` in the modal), so
 *   a keypress meant for an open list never closes the whole screen and loses the message.
 */
import { forwardRef, useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { inModalLayerAbove } from '../ModalPortal'
import { ChevronDown } from 'lucide-react'
import { useIsMobile } from '../../hooks/useIsMobile'
import { BottomSheet } from '../BottomSheet'

export const ChipButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & {
  open?: boolean
  /** The chip holds an answer that is still missing (the folder): drawn in the brand colour. */
  needed?: boolean
  /** No chevron — a chip that opens a dialog rather than a list. */
  plain?: boolean
  /** Half of a joined pill (model · effort): no frame of its own, and the pill draws one chevron. */
  joined?: boolean
}>(function ChipButton({ open, needed, plain, joined, children, style, className, ...rest }, ref) {
  return (
    <button
      {...rest}
      ref={ref}
      type="button"
      aria-haspopup={plain ? 'dialog' : 'listbox'}
      aria-expanded={open}
      className={`ag-composer-task-control ${className ?? ''}`}
      style={{
        display: 'inline-flex', alignItems: 'center', gap: 8, padding: '0 10px', minWidth: 0, maxWidth: '100%', width: '100%',
        cursor: 'pointer', fontSize: 12.5, whiteSpace: 'nowrap',
        ...(open || needed ? { borderColor: 'var(--anthropic-orange)' } : {}),
        ...(joined ? { border: 'none', background: 'transparent', borderRadius: 0, width: 'auto', height: '100%' } : {}),
        ...style,
      }}
    >
      {children}
      {!plain && !joined && <ChevronDown size={13} aria-hidden style={{ flexShrink: 0, color: 'var(--text-tertiary)' }} />}
    </button>
  )
})

export function ChipMenu({ open, onOpenChange, lang, title, trigger, children, minWidth = 300, maxWidth = 440, fill }: {
  /** Take the whole width of the slot (a phone's stacked chips). */
  fill?: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  lang: 'pt' | 'en'
  /** The sheet's title on a phone, and the popover's accessible name. */
  title: string
  trigger: (p: { open: boolean; toggle: () => void }) => ReactNode
  children: ReactNode
  minWidth?: number
  maxWidth?: number
}) {
  const isMobile = useIsMobile()
  const anchor = useRef<HTMLSpanElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; maxHeight: number } | null>(null)

  useLayoutEffect(() => {
    if (!open || isMobile || !anchor.current) { setPos(null); return }
    const r = anchor.current.getBoundingClientRect()
    const below = window.innerHeight - r.bottom - 12
    const above = r.top - 12
    const up = below < 300 && above > below
    const width = Math.min(maxWidth, Math.max(minWidth, window.innerWidth - 16))
    setPos({
      left: Math.max(8, Math.min(r.left, window.innerWidth - width - 8)),
      ...(up ? { bottom: window.innerHeight - r.top + 4 } : { top: r.bottom + 4 }),
      maxHeight: Math.max(160, up ? above : below),
    })
  }, [open, isMobile, minWidth, maxWidth])

  useEffect(() => {
    if (!open || isMobile) return
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node
      if (anchor.current?.contains(t) || menu.current?.contains(t) || inModalLayerAbove(t, menu.current)) return
      onOpenChange(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open, isMobile, onOpenChange])

  return (
    <span ref={anchor} style={{ display: 'inline-flex', minWidth: 0, maxWidth: '100%', ...(fill ? { width: '100%' } : {}) }}>
      {trigger({ open, toggle: () => onOpenChange(!open) })}
      {open && isMobile && (
        <BottomSheet open onClose={() => onOpenChange(false)} title={title} lang={lang}>
          <div style={{ padding: '4px 8px 12px' }}>{children}</div>
        </BottomSheet>
      )}
      {open && !isMobile && pos && createPortal(
        <div
          ref={menu}
          role="dialog"
          aria-label={title}
          data-chip-menu
          style={{
            position: 'fixed', left: pos.left, ...(pos.top !== undefined ? { top: pos.top } : { bottom: pos.bottom }),
            zIndex: 1200, minWidth, maxWidth, maxHeight: pos.maxHeight, overflowY: 'auto', boxSizing: 'border-box',
            background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 12,
            boxShadow: '0 8px 28px rgba(0,0,0,0.35)', padding: 6,
          }}
        >
          {children}
        </div>,
        document.body,
      )}
    </span>
  )
}

/** One row of a chip's list: a check (or the row's own mark), the words, and a trailing tag. */
export function MenuRow({ selected, onClick, children, disabled, role = 'option', tall, style, ...rest }: {
  selected?: boolean
  onClick: () => void
  children: ReactNode
  disabled?: boolean
  role?: 'option' | 'menuitem'
  tall?: boolean
  style?: React.CSSProperties
} & Record<`data-${string}`, string | undefined>) {
  const isMobile = useIsMobile()
  return (
    <button
      {...rest}
      type="button"
      role={role}
      aria-selected={role === 'option' ? !!selected : undefined}
      disabled={disabled}
      onClick={onClick}
      style={{
        display: 'flex', alignItems: 'center', gap: 10, width: '100%', boxSizing: 'border-box', textAlign: 'left',
        padding: tall ? '9px 12px' : '7px 10px', minHeight: isMobile ? 44 : undefined, borderRadius: 8, cursor: disabled ? 'default' : 'pointer',
        // Selected = glass + a gradient edge on the border, never an underline.
        border: '1px solid transparent',
        ...(selected ? {
          background: 'linear-gradient(var(--bg-elevated), var(--bg-elevated)) padding-box, linear-gradient(135deg, var(--anthropic-orange), color-mix(in srgb, var(--anthropic-orange) 25%, transparent)) border-box',
          backgroundColor: 'var(--anthropic-orange-dim)',
          boxShadow: 'inset 0 0 0 999px var(--anthropic-orange-dim)',
        } : { background: 'transparent' }),
        color: 'var(--text-primary)', fontFamily: 'inherit', fontSize: 13, opacity: disabled ? 0.55 : 1,
        ...style,
      }}
    >
      {children}
    </button>
  )
}

export function MenuHeading({ children }: { children: ReactNode }) {
  return (
    <div style={{ padding: '6px 10px 4px', fontSize: 10.5, fontWeight: 700, letterSpacing: 0.5, textTransform: 'uppercase', color: 'var(--text-tertiary)' }}>
      {children}
    </div>
  )
}
