/**
 * ChipSelect — a value that is a COLOURED WORD, chosen from a short closed list.
 *
 * Status and priority are set from six places (the rail, a table cell, a card, the batch bar, the
 * create wizard, the blocked dialog) and every one of them used to draw its own control: a grid of
 * chips here, a row of buttons there, a bespoke dropdown in the table. Three shapes for one act, and
 * the grids cost four rows of vertical space to say a single word.
 *
 * It is one component now, and it is a SELECT everywhere — you read the current value in one row and
 * change it in one click, which is the same number of clicks a grid costs once you have found the
 * right chip in it.
 *
 * The panel is FIXED and lives in a portal. A dropdown inside a table opens into the table's own
 * scroll box and is cut off by it — which is exactly what the status cell did, showing two of seven
 * options with the rest clipped below the row. `position: fixed` means no ancestor's overflow can
 * clip it; the position is measured from the trigger and clamped to the viewport, and it flips
 * ABOVE the trigger when the room below is not enough, because a panel that opens off the bottom of
 * the screen is a panel nobody can use.
 */

import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, Loader } from 'lucide-react'
import { useIsMobile } from '../../hooks/useIsMobile'
import { scrollIsOutside } from '../../lib/popoverScroll'
import { PORTALLED_POPOVER_Z } from '../../lib/zLayers'
import { surface } from './board'

export interface ChipOption {
  value: string
  label: string
  color: string
  dim: string
}

export interface ChipSelectProps {
  write?: boolean
  value: string
  options: readonly ChipOption[]
  onPick: (v: string) => void
  disabled?: boolean
  pending?: boolean
  pendingLabel?: string
  /** Tight cells (a table row) get less padding; a rail or a form gets the roomier one. */
  compact?: boolean
  /** Fill the column it sits in. Off for the batch bar, where it sits among other buttons. */
  block?: boolean
  title?: string
}

/** The compact chip recipe shared by editable and read-only header chips. */
export function chipStyle(color: string, dim: string): CSSProperties {
  return {
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6,
    boxSizing: 'border-box', height: 24, padding: '0 8px', borderRadius: 5,
    border: `1px solid ${color}`, background: dim, color,
    fontSize: 12, fontWeight: 600, lineHeight: 1, whiteSpace: 'nowrap', fontFamily: 'inherit',
  }
}

/** Room a seven-option panel needs. Measured, not guessed: 7 rows + padding at the mobile height. */
const PANEL_MAX = 340

export function ChipSelect({
  write = true, value, options, onPick, disabled: disabledProp, pending, pendingLabel = 'Saving', compact, block = true, title,
}: ChipSelectProps) {
  const disabled = disabledProp || pending
  const isMobile = useIsMobile()
  const [open, setOpen] = useState(false)
  const [at, setAt] = useState<{ left: number; top?: number; bottom?: number; width: number } | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const current = options.find(o => o.value === value) ?? options[options.length - 1]

  // A panel anchored to a trigger in normal flow must not chase it: close instead. Same rule the
  // settings popovers follow — a panel that has drifted away from its control is worse than one
  // that shut. But the panel is PORTALED into `document.body`, so it is never a descendant of the
  // trigger — the capture-phase listener also fires when the panel's OWN option list scrolls (a
  // seven-option list on a short screen), and closing on that made the options past the fold
  // unreachable. Only a scroll outside the panel closes it.
  useEffect(() => {
    if (!open) return
    const close = () => setOpen(false)
    const onScroll = (e: Event) => {
      if (scrollIsOutside(panel.current, e.target)) close()
    }
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', close)
    }
  }, [open])

  if (!current) return null

  const toggle = () => {
    if (disabled) return
    if (open) { setOpen(false); return }
    const r = trigger.current?.getBoundingClientRect()
    if (!r) return
    const height = Math.min(PANEL_MAX, options.length * (isMobile ? 48 : 30) + 16)
    const below = window.innerHeight - r.bottom
    const width = Math.max(r.width, 150)
    setAt({
      left: Math.min(Math.max(8, r.left), window.innerWidth - width - 8),
      width,
      // Flip up when there is not room below and there IS above — the case a table's last row hits.
      ...(below < height && r.top > below
        ? { bottom: window.innerHeight - r.top + 4 }
        : { top: r.bottom + 4 }),
    })
    setOpen(true)
  }

  return (
    <>
      <button data-agx-write={write ? true : undefined} className="ag-tap"
        ref={trigger}
        onClick={e => { e.stopPropagation(); toggle() }}
        disabled={disabled}
        aria-busy={pending || undefined}
        title={title}
        style={{
          width: block ? '100%' : undefined,
          cursor: disabled ? 'default' : 'pointer',
          ...chipStyle(current.color, current.dim),
          justifyContent: block ? 'space-between' : 'center',
          ...(compact ? {} : { height: isMobile ? 44 : 32, padding: isMobile ? '0 11px' : '0 10px', borderRadius: 7 }),
          opacity: disabled ? 0.6 : 1,
        }}
      >
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{current.label}</span>
        {pending && <Loader size={12} className="ag-working-spin" aria-label={pendingLabel} />}
        {!disabled && <ChevronDown size={compact ? 10 : 12} style={{ flexShrink: 0, opacity: 0.75 }} />}
      </button>
      {open && at && createPortal(
        <>
          <div
            onClick={e => { e.stopPropagation(); setOpen(false) }}
            style={{ position: 'fixed', inset: 0, zIndex: PORTALLED_POPOVER_Z - 1 }}
          />
          <div ref={panel} data-chip-select-panel data-composer-menu style={{
            position: 'fixed', left: at.left, width: at.width, zIndex: PORTALLED_POPOVER_Z,
            ...(at.bottom !== undefined ? { bottom: at.bottom } : { top: at.top }),
            ...surface, background: 'var(--bg-elevated)', padding: 4, display: 'grid', gap: 2,
            boxShadow: 'var(--shadow-elevated)', maxHeight: PANEL_MAX, overflowY: 'auto',
          }}>
            {options.map(o => (
              <button data-agx-write={write ? true : undefined}
                // A MENU ROW pays its 44px in PAINT. `.ag-tap` is for controls whose smallness is
                // their meaning; these sit in a `gap: 2` list, where a projected box covers the row
                // above and its bottom band selects the row below.
                key={o.value}
                disabled={disabled}
                onClick={e => {
                  e.stopPropagation()
                  setOpen(false)
                  if (o.value !== value) onPick(o.value)
                }}
                style={{
                  border: `1px solid ${o.value === value ? o.color : 'transparent'}`,
                  cursor: 'pointer', textAlign: 'left', padding: '6px 9px', borderRadius: 5,
                  minHeight: isMobile ? 44 : undefined,
                  background: o.value === value ? o.dim : 'transparent',
                  color: o.color, fontSize: 11.5, fontWeight: 600,
                }}
              >{o.label}</button>
            ))}
          </div>
        </>,
        document.body,
      )}
    </>
  )
}

/** The status options, in board order — so every select offers them in the same sequence. */
export function statusOptions(
  STATUS: Record<string, { label: string; color: string; dim: string }>,
  order: readonly string[],
): ChipOption[] {
  return order.map(id => ({
    value: id, label: STATUS[id]!.label, color: STATUS[id]!.color, dim: STATUS[id]!.dim,
  }))
}
