/**
 * PickerMenu — the board's multi-select, in the shape the rest of the app draws one.
 *
 * Three lists needed the same control and had three implementations: which column groups the table
 * shows, which columns each row shows, and which groups the KANBAN shows (that one did not exist at
 * all, which is why the board was seven columns wide and cut off with no way to narrow it).
 *
 * It follows the settings screens' popover contract — `position: fixed` in a portal, measured from
 * the trigger, clamped to the viewport, closing on scroll — because a menu that opens inside a
 * scrolling table gets clipped by it, and one anchored `right: 0` opens leftward across the nav.
 *
 * It also REORDERS: the columns of a table are a sequence, not a set, and the only honest way to
 * say "cost before tokens" is to drag one above the other. Dragging is offered on the ticked rows
 * only — an unticked row has no position to hold.
 *
 * **And dragging is never the only way to reorder.** HTML5 drag-and-drop does not exist on a touch
 * screen: on a phone the grip handle is a decoration and the note under the list asks for a gesture
 * the device cannot make, so the order was reorderable on a desktop and frozen everywhere else.
 * Every ticked row therefore carries ▲/▼ buttons — a real control, reachable by thumb and by
 * keyboard, doing exactly what the drag does.
 *
 * **TABS** (`tabs`) put two related lists behind ONE trigger — the task table's "Columns" holds the
 * deliveries' columns and the subtasks' columns side by side, where two neighbouring buttons named
 * "Columns" and "Subtask columns" read as one control said twice. Each tab is a whole list of its
 * own (items, value, order, note); the panel only swaps which one it draws.
 */

import { useEscapeOwner } from '../../lib/overlayStack'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, ChevronUp, GripVertical } from 'lucide-react'
import { useIsMobile } from '../../hooks/useIsMobile'
import { scrollIsOutside } from '../../lib/popoverScroll'
import { PORTALLED_POPOVER_Z } from '../../lib/zLayers'
import { microLabel, surface } from './board'
import { boardCopy, type Lang } from './copy'

export interface PickerItem {
  value: string
  label: string
  /** A count or a hint, right-aligned. A HIDDEN group still says how much is in it. */
  hint?: string
  color?: string
}

export interface PickerList {
  /** Everything offerable, in the order it should be listed when nothing is ordered. */
  items: readonly PickerItem[]
  /** What is ticked, IN ORDER when the list is orderable. */
  value: readonly string[]
  onChange: (next: string[]) => void
  /** Drag the ticked rows to reorder. Off for a set (which groups show), on for a sequence. */
  orderable?: boolean
  /** One sentence under the list, saying what the choice means. */
  note?: string
}

export interface PickerTab extends PickerList { id: string; label: string }

export type PickerMenuProps = PickerMenuBase & (PickerList | { tabs: readonly PickerTab[] })

interface PickerMenuBase {
  /** The trigger's contents. */
  children: React.ReactNode
  title: string
  width?: number
  /** Ceiling in px; the panel is also clamped to the room left under its trigger. */
  maxHeight?: number
  triggerStyle?: React.CSSProperties
  /** The reader's language, for the ▲▼ buttons' own `aria-label`s — everything else here (the
   *  title, the note, the trigger's contents) is already text the caller passes in, already
   *  localized from `boardCopy`. Absent = English, for a caller that has not been threaded yet. */
  lang?: Lang
}

/**
 * PanelMenu — the ONE portal panel: a trigger and a `position: fixed` surface (bg-elevated,
 * shadow-elevated) measured from it, clamped to the viewport and closed on outside scroll.
 *
 * `PickerMenu` is this panel holding a checkbox list; the task header's pills (links, blockers,
 * dates), the unified view bar's sort segment and the row-actions menu hold other content in the
 * SAME panel, so every popover on the task screens opens, flips and closes the same way.
 */
export function PanelMenu({
  children, title, width = 250, maxHeight = 380, triggerStyle, triggerClassName, ariaLabel, align = 'left', render, onOpenChange,
}: {
  /** The trigger's contents. */
  children: React.ReactNode
  /** A micro-label on top of the panel; absent draws none. */
  title?: string
  width?: number
  /** Ceiling in px; also clamped to the room left under the trigger. */
  maxHeight?: number
  triggerStyle?: React.CSSProperties
  /** e.g. `ag-tap`, to project the 44px touch hit area around a small trigger. */
  triggerClassName?: string
  ariaLabel?: string
  /** `right` opens the panel flush with the trigger's right edge (a trigger at a screen edge). */
  align?: 'left' | 'right'
  /** The panel's body. `close` shuts it (a menu row that acts, then leaves). */
  render: (close: () => void) => React.ReactNode
  onOpenChange?: (open: boolean) => void
}) {
  const [open, setOpenState] = useState(false)
  const [at, setAt] = useState<{ left: number; top: number } | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const setOpen = (v: boolean) => { setOpenState(v); onOpenChange?.(v) }
  const wasOpen = useRef(false)
  // Closing hands focus back to the button that opened the panel (Esc, outside click, a row that acts).
  useEffect(() => {
    if (wasOpen.current && !open) trigger.current?.focus()
    wasOpen.current = open
  }, [open])

  useEscapeOwner(open, () => setOpen(false))
  useEffect(() => {
    if (!open) return
    const close = () => { setOpenState(false); onOpenChange?.(false) }
    const onScroll = (e: Event) => {
      if (scrollIsOutside(panel.current, e.target)) close()
    }
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', close)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={triggerClassName}
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        style={triggerStyle}
        onClick={() => {
          if (open) { setOpen(false); return }
          const r = trigger.current?.getBoundingClientRect()
          if (!r) return
          const w = Math.min(width, window.innerWidth - 16)
          const left = align === 'right' ? r.right - w : r.left
          setAt({
            left: Math.min(Math.max(8, left), window.innerWidth - w - 8),
            top: r.bottom + 6,
          })
          setOpen(true)
        }}
      >{children}</button>
      {open && at && createPortal(
        <>
          <div onClick={() => setOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: PORTALLED_POPOVER_Z - 1 }} />
          <div ref={panel} role="dialog" aria-label={title ?? ariaLabel} style={{
            position: 'fixed', left: at.left, top: at.top, width: Math.min(width, window.innerWidth - 16), zIndex: PORTALLED_POPOVER_Z,
            ...surface, background: 'var(--bg-elevated)', padding: 8, display: 'grid', gap: 2,
            boxShadow: 'var(--shadow-elevated)', maxHeight: `min(${maxHeight}px, ${Math.max(160, window.innerHeight - at.top - 8)}px)`, overflowY: 'auto',
          }}>
            {title && <div style={{ ...microLabel, marginBottom: 3 }}>{title}</div>}
            {render(() => setOpen(false))}
          </div>
        </>,
        document.body,
      )}
    </>
  )
}

/**
 * The ONE menu row: what every row in a task-screen popover looks like (the Columns list, the lane
 * choice, the row actions). `on` is the ticked/selected look; `color` overrides the text colour.
 */
export const menuRowStyle = (
  mobile: boolean, on = true, color?: string,
): React.CSSProperties => ({
  display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', width: '100%',
  padding: '6px 8px', borderRadius: 6, fontSize: 12, fontFamily: 'inherit', textAlign: 'left',
  border: 'none', minHeight: mobile ? 44 : 28,
  background: on ? 'var(--bg-card-hover)' : 'transparent',
  color: color ?? (on ? 'var(--text-primary)' : 'var(--text-tertiary)'),
})

export function PickerMenu(props: PickerMenuProps) {
  const isMobile = useIsMobile()
  const copy = boardCopy(props.lang ?? 'en')
  const [tab, setTab] = useState(0)
  const tabs = 'tabs' in props ? props.tabs : null
  const p: PickerMenuBase & PickerList = tabs
    ? { ...props, ...tabs[Math.min(tab, tabs.length - 1)]! }
    : props as PickerMenuBase & PickerList
  const [drag, setDrag] = useState<string | null>(null)
  const width = p.width ?? 250

  // Ticked first and IN THEIR ORDER, then the rest. The list then reads as what the table looks
  // like, which is the only way a drag-to-reorder makes sense at a glance.
  const ordered = p.orderable
    ? [
      ...p.value
        .map(v => p.items.find(i => i.value === v))
        .filter((i): i is PickerItem => i !== undefined),
      ...p.items.filter(i => !p.value.includes(i.value)),
    ]
    : p.items

  const toggle = (v: string) => {
    p.onChange(p.value.includes(v) ? p.value.filter(x => x !== v) : [...p.value, v])
  }

  const move = (from: string, to: string) => {
    if (from === to) return
    const next = p.value.filter(v => v !== from)
    const at_ = next.indexOf(to)
    // Dropped on an UNTICKED row: the drag was over nothing, so the order is left alone rather than
    // appending the card somewhere nobody pointed at.
    if (at_ === -1) return
    next.splice(at_, 0, from)
    p.onChange(next)
  }

  /** One step up or down the ticked sequence. Clamped at the ends — a list is not a ring. */
  const step = (v: string, by: 1 | -1) => {
    const from = p.value.indexOf(v)
    const to = from + by
    if (from === -1 || to < 0 || to >= p.value.length) return
    const next = [...p.value]
    next.splice(to, 0, ...next.splice(from, 1))
    p.onChange(next)
  }

  const stepButton = (v: string, by: 1 | -1, disabled: boolean) => (
    <button
      onClick={e => { e.stopPropagation(); step(v, by) }}
      disabled={disabled}
      aria-label={by === -1 ? copy.pickers.moveUp : copy.pickers.moveDown}
      className="ag-tap-icon"
      style={{
        background: 'none', border: 'none', padding: 0, flexShrink: 0,
        display: 'flex', alignItems: 'center', justifyContent: 'center', width: 18, height: 18,
        color: disabled ? 'var(--border)' : 'var(--text-tertiary)',
        cursor: disabled ? 'default' : 'pointer',
      }}
    >{by === -1 ? <ChevronUp size={13} /> : <ChevronDown size={13} />}</button>
  )

  return (
    <PanelMenu
      title={p.title}
      width={width}
      {...(p.triggerStyle ? { triggerStyle: p.triggerStyle } : {})}
      render={() => (
        <>
        {tabs && (
          <div role="tablist" style={{
            display: 'flex', gap: 2, padding: 2, marginBottom: 4, borderRadius: 7,
            background: 'var(--bg-surface)', border: '1px solid var(--border)',
          }}>
            {tabs.map((t, i) => {
              const on = i === Math.min(tab, tabs.length - 1)
              return (
                <button
                  key={t.id} type="button" role="tab" aria-selected={on}
                  onClick={() => setTab(i)}
                  style={{
                    flex: 1, border: 'none', borderRadius: 5, cursor: 'pointer', fontFamily: 'inherit',
                    fontSize: 11.5, fontWeight: 600, minHeight: isMobile ? 40 : 24,
                    background: on ? 'var(--bg-card-hover)' : 'transparent',
                    color: on ? 'var(--text-primary)' : 'var(--text-tertiary)',
                  }}
                >{t.label}</button>
              )
            })}
          </div>
        )}
        {ordered.map(item => {
          const on = p.value.includes(item.value)
          return (
            <div
              key={item.value}
              draggable={p.orderable === true && on}
              onDragStart={() => setDrag(item.value)}
              onDragEnd={() => setDrag(null)}
              onDragOver={e => { if (drag && on) e.preventDefault() }}
              onDrop={e => {
                e.preventDefault()
                if (drag) move(drag, item.value)
                setDrag(null)
              }}
              onClick={() => toggle(item.value)}
              style={{
                ...menuRowStyle(isMobile, on),
                width: undefined,
                opacity: drag === item.value ? 0.45 : 1,
              }}            >
              {p.orderable && (
                <GripVertical
                  size={12}
                  style={{
                    flexShrink: 0,
                    // Only a ticked row can be dragged, and only a ticked row shows the grip —
                    // a handle that does nothing is worse than none.
                    color: on ? 'var(--text-tertiary)' : 'transparent',
                    cursor: on ? 'grab' : 'default',
                  }}
                />
              )}
              <span style={{
                width: 14, height: 14, borderRadius: 4, flexShrink: 0,
                display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                border: `1px solid ${on ? 'var(--anthropic-orange)' : 'var(--border)'}`,
                background: on ? 'var(--anthropic-orange)' : 'transparent',
                color: '#fff',
              }}>{on && <Check size={10} />}</span>
              <span style={{
                flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis',
                whiteSpace: 'nowrap', color: item.color ?? undefined,
              }}>{item.label}</span>
              {item.hint !== undefined && (
                <span style={{ ...microLabel, fontSize: 10.5, flexShrink: 0 }}>{item.hint}</span>
              )}
              {p.orderable && on && (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 1, flexShrink: 0 }}>
                  {stepButton(item.value, -1, p.value.indexOf(item.value) === 0)}
                  {stepButton(item.value, 1, p.value.indexOf(item.value) === p.value.length - 1)}
                </span>
              )}
            </div>
          )
        })}
        {p.note && (
          <div style={{
            ...microLabel, textTransform: 'none', letterSpacing: 0, padding: '4px 8px',
            lineHeight: 1.5,
          }}>{p.note}</div>
        )}
        </>
      )}
    >{p.children}</PanelMenu>
  )
}
