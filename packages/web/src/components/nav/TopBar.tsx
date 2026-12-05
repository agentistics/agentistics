import { useLayoutEffect, useRef } from 'react'
import { TOPBAR_Z } from '../../lib/zLayers'
/**
 * TopBar — the fixed strip along the top of the PAGE, to the right of the aside.
 *
 * The aside now runs the full height of the window and carries its own mark and collapse control
 * (`AsideHeader`), so this strip starts where the aside ends and holds only what the current
 * screen wants in it. It used to span the whole window with a left column standing over the aside,
 * which made the aside stop at the header instead of running to the top.
 *
 * There are deliberately no history arrows. They were tried, they duplicated the browser's own in
 * every context except an installed PWA, and they were removed.
 *
 * The SELECTED SESSION's title, view tabs and actions ride here, in `trailing`. It is deliberately
 * an opaque node rather than session-shaped props: this component knows about a strip and a slot,
 * and nothing about sessions. Absent is the normal case; the strip is then just the band.
 */

export interface TopBarProps {
  height: number
  /** The aside's current width; the strip starts exactly there. */
  asideWidth: number
  /**
   * Whatever the current screen wants in this strip. Absent on most screens, and absent is the
   * normal case — this is a place to put something, not a slot that must be filled.
   */
  trailing?: React.ReactNode
  /**
   * Give `trailing` exactly the box `<main>`'s content has, so a row drawn here can line up with the
   * body under it. The strip starts at the aside's edge, so it already IS that box — this only
   * drops the 9px decorative inset a title wants and a self-centring max-width row must not have.
   */
  trailingFlush?: boolean
  /**
   * OWNER-APPROVED VISUAL (2026-09-26): the sessions workspace's pane now carries its own
   * border, 5px below this strip — see `SessionsPage.tsx`'s `PANE_INSET`. Keeping this bottom
   * border too would sandwich a gap between two lines instead of reading as one inset card, so the
   * ONE caller in the sessions workspace passes `true`; every other screen keeps its border.
   */
  noBottomBorder?: boolean
  /**
   * A full-width row ABOVE the strip proper (the session tab strip, VS Code order: tabs first, then
   * the title line). `height` is the strip's own; the fixed box grows by `aboveHeight` on top.
   */
  above?: React.ReactNode
  aboveHeight?: number
  below?: React.ReactNode
  onBelowHeight?: (height: number) => void
}

export function TopBar({ height, asideWidth, trailing, trailingFlush = false, noBottomBorder = false, above, aboveHeight = 0, below, onBelowHeight }: TopBarProps) {
  const belowRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = belowRef.current
    if (!el) { onBelowHeight?.(0); return }
    const measure = () => onBelowHeight?.(el.getBoundingClientRect().height)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [below, onBelowHeight])
  return (
    <div
      style={{
        position: 'fixed', top: 'var(--ag-voice-strip-h, 0px)', left: asideWidth, right: 0, minHeight: height + (above ? aboveHeight : 0), zIndex: TOPBAR_Z,
        display: 'flex', flexDirection: 'column', padding: 0, boxSizing: 'border-box',
        // On the Sessions board (`noBottomBorder`) the bar is FRAME, not a panel: the same ground
        // colour as the gaps and the icon rail, so the board reads as one surface.
        background: noBottomBorder ? 'var(--bg-base)' : 'var(--bg-surface)',
        borderBottom: noBottomBorder ? 'none' : '1px solid var(--border)',
        // Follows the aside's own fold, on the same curve `<main>`'s left padding uses.
        transition: 'left 0.22s cubic-bezier(0.22, 1, 0.36, 1)',
      }}
    >
      {/* `minWidth: 0` so a long session title truncates instead of pushing the strip wider than the
          window — the one thing a fixed full-width bar must never do. 9px, not 4: the title starts
          on the same vertical line as the content inside the session below it. FLUSH drops even
          that. */}
      {above ? <div style={{ height: aboveHeight, flexShrink: 0, minWidth: 0 }}>{above}</div> : null}
      {trailing && (
        <div style={{
          height, flexShrink: 0, minWidth: 0, display: 'flex', alignItems: 'center', gap: 10,
          paddingLeft: trailingFlush ? 0 : 9,
        }}>
          {trailing}
        </div>
      )}
      {below ? <div ref={belowRef} style={{ flexShrink: 0, minWidth: 0 }}>{below}</div> : null}
    </div>
  )
}
