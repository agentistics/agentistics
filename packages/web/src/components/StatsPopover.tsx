import React, { useEffect, useRef } from 'react'
import { useEscapeOwner } from '../lib/overlayStack'

/**
 * StatsPopover — the dashboard's "Stats" control: a trigger and a surface that opens OVER the page.
 *
 * The surface is absolute, so opening it moves nothing (it used to be a row of its own above the
 * page, pushing everything down). Closes on Escape and on a press outside.
 */
export function StatsPopover({ open, onOpenChange, trigger, children, block }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  trigger: React.ReactNode
  children: React.ReactNode
  /** The phone's full-width row: the surface spans it instead of hanging from the trigger's right. */
  block?: boolean
}) {
  const root = useRef<HTMLDivElement>(null)
  useEscapeOwner(open, () => onOpenChange(false))

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) onOpenChange(false)
    }
    // Capture: a control that stops propagation must not keep the popover open.
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [open, onOpenChange])

  return (
    <div ref={root} style={{ position: 'relative', ...(block ? {} : { display: 'flex', flexDirection: 'column', alignItems: 'flex-end' }) }}>
      {trigger}
      {open && (
        <div
          role="dialog"
          data-stats-popover
          style={{
            position: 'absolute', top: 'calc(100% + 6px)', zIndex: 310,
            ...(block
              ? { left: 8, right: 8 }
              : { right: 0, width: 'max-content', maxWidth: 'min(880px, calc(100vw / var(--ui-zoom, 1) - 48px))' }),
            background: 'var(--bg-elevated)', border: '1px solid var(--border)',
            borderRadius: 'var(--radius-md)', boxShadow: 'var(--shadow-elevated)',
            boxSizing: 'border-box',
          }}
        >
          {children}
        </div>
      )}
    </div>
  )
}
