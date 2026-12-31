import React, { useState } from 'react'
import { createPortal } from 'react-dom'
import { Pencil, Check, AlertTriangle, Info, ChevronDown, Download } from 'lucide-react'
import { useIsMobile } from '../../hooks/useIsMobile'
import { useEscapeOwner } from '../../lib/overlayStack'
import { PORTALLED_POPOVER_Z } from '../../lib/zLayers'
import { RevealButton, REVEAL_PAD } from '../../components/PasswordReveal'

// ScopeNote
// A subtle info banner explaining WHICH resources the signed-in account can see on a governance
// page (so a scoped manager/user understands the list is their access, not missing data).
export function ScopeNote({ children }: { children: React.ReactNode }) {
  return (
    <div style={{
      display: 'flex', alignItems: 'flex-start', gap: 8, marginBottom: 16,
      padding: '9px 12px', borderRadius: 8,
      background: 'color-mix(in srgb, var(--anthropic-orange) 8%, transparent)',
      border: '1px solid color-mix(in srgb, var(--anthropic-orange) 28%, transparent)',
      fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5,
    }}>
      <Info size={14} style={{ color: 'var(--anthropic-orange)', flexShrink: 0, marginTop: 1 }} />
      <span>{children}</span>
    </div>
  )
}

/** The dialog's own max-height, one place for both the panel and its split columns. */
const dialogMaxHeight = (mobileSheet: boolean) => mobileSheet ? 'calc(92dvh / var(--ui-zoom, 1))' : 'calc(100dvh / var(--ui-zoom, 1) - 32px)'
/** Each split column's ceiling: the dialog's max-height minus its 22px padding and 1px border, twice,
 *  so only the columns scroll and the panel never outgrows the screen. */
const splitBodyMax = (mobileSheet: boolean) => `calc(${dialogMaxHeight(mobileSheet)} - 46px)`

// ConfirmModal
// Centered confirmation dialog for destructive actions (delete/revoke/remove). Renders nothing
// when `open` is false. Backdrop click + Escape = cancel. The confirm button is red (danger).
export function ConfirmModal({ write = true, open, title, message, confirmLabel, cancelLabel, onConfirm, onCancel, requireText, requireTextHint, focusCancel, focusPanel = false, children, footer, tone = 'danger', icon, busy, maxWidth = 420, mobileSheet = false, className, headerAction, closeLabel, aside, splitFrom = 900, lockCancel = false, layer, noIcon = false, footerHint, placement = 'center' }: {
  /** Where the panel sits on a wide screen: `center` (default) or `top` — near the top edge, under the header of whatever it was opened from (the leave dialog). A phone sheet ignores it. */
  placement?: 'center' | 'top'
  /** Title with no icon chip beside it (the leave dialog). */
  noIcon?: boolean
  /** A muted line UNDER the answer buttons (e.g. "Esc goes back"). */
  footerHint?: React.ReactNode
  /** Optional wider content and phone bottom-sheet presentation; defaults preserve confirmations. */
  maxWidth?: number
  mobileSheet?: boolean
  className?: string
  headerAction?: React.ReactNode
  closeLabel?: string
  /** A long list that scrolls on its own. From `splitFrom` px of viewport it is the RIGHT column (the
   *  title, message, children and buttons stay left); narrower, it sits under the message and the
   *  panel stops scrolling as a whole, so the header and the buttons are always on screen. */
  aside?: React.ReactNode
  splitFrom?: number
  /** The confirmed action cannot be aborted once sent: while true, Cancel is disabled and Esc/backdrop do nothing. */
  lockCancel?: boolean
  /** Render into `document.body` at this z-index instead of in place at 2000. For a dialog opened from
   *  inside a panel whose stacking context sits UNDER the sidebar (z 200): in place, its `fixed`
   *  backdrop is trapped in that context and the sidebar covers its left edge. A value between the
   *  sidebar (200) and the Nay dock (`WINDOW_Z_BASE` 410) keeps the Nay chat above it, as it is meant
   *  to be over everything. */
  layer?: number
  open: boolean
  title: string
  message: string
  confirmLabel: string
  cancelLabel: string
  onConfirm: () => void
  onCancel: () => void
  /** Whether confirming changes app state. False for navigation or dismissal only. */
  write?: boolean
  /** When set, the operator must type this EXACTLY before confirm enables — the guard against
   *  deleting the wrong thing on muscle memory. Omit it for a plain yes/no confirmation. */
  requireText?: string
  /** Prompt shown above the input, e.g. `Type "Client X" to confirm`. */
  requireTextHint?: string
  /** Keep long content at the top instead of scrolling to its first input. */
  focusPanel?: boolean
  focusCancel?: boolean
  children?: React.ReactNode
  /** Optional replacement for the standard two-button footer. */
  footer?: React.ReactNode
  /** `danger` (default): red button + warning triangle, for delete/revoke. `default`: the app's
   *  accent button + a neutral icon, for a confirmation that destroys nothing (an install). */
  tone?: 'danger' | 'default'
  /** Replaces the tone's icon (the `default` tone's is a download arrow, right for an install only). */
  icon?: React.ReactNode
  /** The confirmed action is running: the confirm button is disabled until it answers. */
  busy?: boolean
}) {
  const isMobile = useIsMobile()
  const [vw, setVw] = React.useState(() => (typeof window === 'undefined' ? 0 : window.innerWidth))
  React.useEffect(() => {
    if (!aside) return
    const on = () => setVw(window.innerWidth)
    on()
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [aside])
  const split = !!aside && !isMobile && vw >= splitFrom
  const [typed, setTyped] = React.useState('')
  // Reset between openings, otherwise the previous answer would pre-arm the next delete.
  React.useEffect(() => { if (open) setTyped('') }, [open])
  const armed = (requireText === undefined || typed === requireText) && !busy
  // The top-most overlay owns Escape (lib/overlayStack): a Drawer or screen underneath stays open.
  const locked = lockCancel
  const cancel = locked ? () => {} : onCancel
  useEscapeOwner(open, cancel)
  const titleId = React.useId()
  const panelRef = React.useRef<HTMLDivElement>(null)
  // The opener is read DURING the render that first shows the dialog: an effect is too late, because a
  // child's autoFocus (the requireText input, the focusCancel button) already ran at commit.
  const openerRef = React.useRef<HTMLElement | null>(null)
  const wasOpen = React.useRef(false)
  if (open && !wasOpen.current && typeof document !== 'undefined') openerRef.current = document.activeElement as HTMLElement | null
  wasOpen.current = open
  // Dialog focus: remember what had it, move into the panel on open, trap Tab inside, give it back on close.
  React.useEffect(() => {
    if (!open) return
    const prev = openerRef.current
    const panel = panelRef.current
    const focusables = () => Array.from(panel?.querySelectorAll<HTMLElement>(
      'button:not([disabled]),[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])') ?? [])
    if (panel && !panel.contains(document.activeElement)) (focusPanel ? panel : focusables()[0] ?? panel).focus({ preventScroll: true })
    const trap = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || !panel) return
      const f = focusables()
      if (f.length === 0) { e.preventDefault(); panel.focus(); return }
      const first = f[0]!, last = f[f.length - 1]!
      if (!panel.contains(document.activeElement) || document.activeElement === panel) { e.preventDefault(); (e.shiftKey ? last : first).focus() }
      else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', trap)
    return () => {
      document.removeEventListener('keydown', trap)
      if (prev && prev.isConnected) prev.focus()
    }
  }, [open, focusPanel])
  if (!open) return null
  const dialog = (
    <div className={className ? `${className}-backdrop` : undefined} onClick={cancel} style={{
      position: 'fixed', inset: 0, zIndex: layer ?? 2000, display: 'flex', alignItems: mobileSheet && isMobile ? 'flex-end' : placement === 'top' ? 'flex-start' : 'center', justifyContent: 'center',
      background: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(3px)', padding: mobileSheet && isMobile ? 0 : placement === 'top' ? '24px 16px 16px' : 16,
    }}>
      <div className={className} ref={panelRef} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        data-confirm-placement={mobileSheet && isMobile ? 'sheet' : placement}
        data-confirm-layout={aside ? (split ? 'split' : 'stacked') : undefined}
        onClick={e => e.stopPropagation()} style={{ outline: 'none',
        width: '100%', maxWidth: mobileSheet && isMobile ? '100%' : maxWidth, ...(mobileSheet ? { boxSizing: 'border-box' as const } : {}), maxHeight: dialogMaxHeight(mobileSheet), overflowY: aside ? 'hidden' : 'auto', background: 'var(--bg-card)', border: '1px solid var(--border)',
        borderRadius: mobileSheet && isMobile ? '18px 18px 0 0' : 12, padding: mobileSheet && isMobile ? '18px 16px max(18px, env(safe-area-inset-bottom))' : 22, boxShadow: '0 12px 48px rgba(0,0,0,0.5)',
        display: split ? 'grid' : 'flex', flexDirection: 'column', gap: split ? 22 : 14,
        ...(split ? { gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.2fr)', gridTemplateRows: 'minmax(0, auto)', boxSizing: 'border-box' as const } : {}),
      }}>
        {/* Split: the list is first in the DOM (grid-placed on the right) so Tab reads rows → checkbox → buttons, as stacked does. */}
        {split && <div data-confirm-aside style={{ gridColumn: 2, gridRow: 1, minWidth: 0, minHeight: 0, maxHeight: splitBodyMax(mobileSheet), overflowY: 'auto', overscrollBehavior: 'contain' }}>{aside}</div>}
        <div data-confirm-main style={split ? { gridColumn: 1, gridRow: 1, display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0, minHeight: 0, maxHeight: splitBodyMax(mobileSheet), overflowY: 'auto' } : { display: 'contents' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
          {!noIcon && <span style={tone === 'danger'
            ? { display: 'inline-flex', padding: 8, borderRadius: 9, background: 'color-mix(in srgb, #ef4444 15%, transparent)', color: '#ef4444' }
            : { display: 'inline-flex', padding: 8, borderRadius: 9, background: 'var(--anthropic-orange-dim)', color: 'var(--anthropic-orange)' }}>
            {icon ?? (tone === 'danger' ? <AlertTriangle size={17} /> : <Download size={17} />)}
          </span>}
          <span id={titleId} style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)', flex: 1, minWidth: 0 }}>{title}</span>
          {headerAction}
          {closeLabel && <button type="button" aria-label={closeLabel} onClick={onCancel} style={{ ...dialogButtonStyle('secondary', isMobile), width: isMobile ? 44 : undefined, minWidth: isMobile ? 44 : undefined }}>×</button>}
        </div>
        {message && <p style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.55, margin: 0, flexShrink: 0 }}>{message}</p>}
        {aside && !split && (
          <div data-confirm-aside style={{ flex: '1 1 auto', minHeight: 120, overflowY: 'auto', overscrollBehavior: 'contain' }}>{aside}</div>
        )}
        {children}
        {requireText !== undefined && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {requireTextHint && (
              <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>{requireTextHint}</span>
            )}
            <input
              value={typed}
              onChange={e => setTyped(e.target.value)}
              autoFocus
              spellCheck={false}
              autoComplete="off"
              style={{
                width: '100%', boxSizing: 'border-box', padding: isMobile ? '10px 11px' : '8px 11px',
                background: 'var(--bg-elevated)', border: `1px solid ${armed ? '#ef4444' : 'var(--border)'}`,
                borderRadius: 7, fontSize: isMobile ? 16 : 13, color: 'var(--text-primary)',
                outline: 'none', fontFamily: 'inherit',
              }}
            />
          </div>
        )}
        {footer ?? <div data-dialog-footer style={{
          display: 'flex', gap: 8, marginTop: 2, justifyContent: 'flex-end',
          flexDirection: isMobile ? 'column-reverse' : 'row',
          // The phone sheet scrolls as one; the answer buttons stay on the sheet's floor, never below the fold.
          ...(mobileSheet && isMobile ? { position: 'sticky' as const, bottom: 0, zIndex: 1, background: 'var(--bg-card)', padding: '8px 0 2px', boxShadow: '0 -8px 8px -8px rgba(0,0,0,0.35)' } : {}),
        }}>
          <button type="button" autoFocus={focusCancel} onClick={cancel} disabled={locked} style={dialogButtonStyle('secondary', isMobile, locked)}>{cancelLabel}</button>
          <button data-agx-write={write ? true : undefined} type="button" onClick={() => { if (armed) onConfirm() }} disabled={!armed} style={dialogButtonStyle(tone === 'danger' ? 'danger' : 'primary', isMobile, !armed)}>{confirmLabel}</button>
        </div>}
        {footerHint && <div data-dialog-hint style={{ fontSize: 11.5, color: 'var(--text-tertiary)', textAlign: 'right', marginTop: -4 }}>{footerHint}</div>}
        </div>
      </div>
    </div>
  )
  return layer !== undefined && typeof document !== 'undefined' ? createPortal(dialog, document.body) : dialog
}

// SettingsCard
// One detected thing on this machine (an assistant, Docker): icon, name + badges, one line under it, an action, and
// guidance below. `ready` is the green frame.
export function SettingsCard({ icon, title, badge, sub, ready, action, children, flush = false, ...data }: {
  icon: React.ReactNode
  title: string
  badge?: React.ReactNode
  sub?: React.ReactNode
  ready: boolean
  action?: React.ReactNode
  children?: React.ReactNode
  /** Guidance starts at the card's edge instead of under the name (long guidance on a phone). */
  flush?: boolean
  'data-testid'?: string
  'data-state'?: string
}) {
  return (
    <div {...data} data-settings-card style={{
      padding: '14px 16px', borderRadius: 10,
      border: ready ? '1px solid color-mix(in srgb, var(--accent-green) 25%, var(--border))' : '1px solid var(--border)',
      background: ready ? 'color-mix(in srgb, var(--accent-green) 5%, var(--bg-elevated))' : 'var(--bg-elevated)',
      display: 'flex', flexDirection: 'column', gap: 0,
    }}>
      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: children ? 10 : 0 }}>
        <div style={{
          width: 32, height: 32, borderRadius: 8, flexShrink: 0,
          background: 'var(--bg-card)', border: '1px solid var(--border)', color: ready ? 'var(--accent-green)' : 'var(--text-tertiary)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}>{icon}</div>
        <div style={{ flex: '1 1 140px', minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>{title}</span>
            {badge}
          </div>
          {sub && <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 2 }}>{sub}</div>}
        </div>
        {action}
      </div>
      {children && <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingLeft: flush ? 0 : 42 }}>{children}</div>}
    </div>
  )
}

// RecordCard
// The mobile stand-in for a governance table row. A table with 6-8 columns is unreadable at
// 390px, so on mobile each row renders as a stacked card: title + badge, a subtitle, label/value
// field rows, and a footer of full-width 44px actions. The desktop <table> is kept as-is beside
// it — this is an additional branch, never a replacement.
export function RecordCard({ title, subtitle, badge, fields, actions, onClick, leading, fieldLayout = 'inline', children, wrapTitle = false }: {
  children?: React.ReactNode
  fieldLayout?: 'inline' | 'stacked'
  title: React.ReactNode
  wrapTitle?: boolean
  subtitle?: React.ReactNode
  /** Role / presence pill, rendered top-right on the title line. */
  badge?: React.ReactNode
  fields: { label: string; value: React.ReactNode }[]
  /** Rendered in a bordered footer; each direct child stretches to an equal share. */
  actions?: React.ReactNode
  /** Whole-card tap — mirrors the desktop row's onClick (opens the detail drawer). */
  onClick?: () => void
  /** Optional control before the title, e.g. a bulk-select checkbox. */
  leading?: React.ReactNode
}) {
  return (
    <div
      onClick={onClick}
      style={{
        border: '1px solid var(--border)', borderRadius: 'var(--radius-lg)', background: 'var(--bg-card)',
        cursor: onClick ? 'pointer' : 'default', overflow: 'hidden', height: fieldLayout === 'stacked' ? '100%' : undefined,
        display: 'flex', flexDirection: 'column', boxSizing: 'border-box',
      }}
    >
      <div style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
          {leading && <span onClick={e => e.stopPropagation()} style={{ display: 'flex', flexShrink: 0 }}>{leading}</span>}
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: wrapTitle || fieldLayout === 'stacked' ? undefined : 'ellipsis', whiteSpace: wrapTitle || fieldLayout === 'stacked' ? 'normal' : 'nowrap', overflowWrap: wrapTitle || fieldLayout === 'stacked' ? 'anywhere' : undefined }}>{title}</div>
            {subtitle && (
              <div style={{ fontSize: 11.5, color: 'var(--text-tertiary)', overflow: 'hidden', textOverflow: fieldLayout === 'stacked' ? undefined : 'ellipsis', whiteSpace: fieldLayout === 'stacked' ? 'normal' : 'nowrap', overflowWrap: fieldLayout === 'stacked' ? 'anywhere' : undefined, marginTop: 1 }}>{subtitle}</div>
            )}
          </div>
          {badge && <span style={{ flexShrink: 0 }}>{badge}</span>}
        </div>
        {children}
        {fields.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            {fields.map(f => (
              <div key={f.label} style={{ display: 'flex', flexDirection: fieldLayout === 'stacked' ? 'column' : 'row', alignItems: 'flex-start', gap: fieldLayout === 'stacked' ? 3 : 10, fontSize: 12 }}>
                <span style={{ color: 'var(--text-tertiary)', flexShrink: 0, minWidth: 82 }}>{f.label}</span>
                <span style={{ color: 'var(--text-secondary)', minWidth: 0, maxWidth: '100%', flex: fieldLayout === 'stacked' ? undefined : 1, textAlign: fieldLayout === 'stacked' ? 'left' : 'right', overflowWrap: fieldLayout === 'stacked' ? 'anywhere' : undefined }}>{f.value}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      {actions && (
        <div
          onClick={e => e.stopPropagation()}
          style={{
            display: 'flex', gap: 1, borderTop: '1px solid var(--border)', marginTop: 'auto',
            background: 'var(--border)',
          }}
        >
          {actions}
        </div>
      )}
    </div>
  )
}

// RecordCardAction
// A footer button for RecordCard: equal share of the row, 44px tall, flat against its neighbours
// (the 1px gaps in the parent's background show through as hairline dividers).
export function RecordCardAction({ write = false, onClick, children, danger, label, disabled, inline = false }: {
  write?: boolean
  inline?: boolean
  onClick: () => void
  children: React.ReactNode
  danger?: boolean
  label: string
  /** An action that is already running, or that must wait for one. A disabled control that still
   *  LOOKS pressable is how an unanswered click becomes a second request. */
  disabled?: boolean
}) {
  return (
    <button data-agx-write={write ? true : undefined}
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      aria-busy={disabled || undefined}
      style={{
        flex: inline ? '0 0 auto' : 1, minHeight: 44, minWidth: 44, padding: inline ? '0 8px' : undefined, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 7,
        border: inline ? '1px solid var(--border)' : 'none', borderRadius: inline ? 8 : undefined,
        background: inline ? 'var(--bg-elevated)' : 'var(--bg-card)',
        color: danger ? '#ef4444' : inline ? 'var(--text-primary)' : 'var(--text-secondary)',
        fontSize: 12.5, fontWeight: 600, fontFamily: 'inherit',
        cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.5 : 1,
      }}
    >
      {children}
    </button>
  )
}

// Shared presentational primitives for the settings pages. Extracted from the old
// PreferencesModal so the settings pages (which replace the modal tabs) keep an
// identical look without depending on the soon-to-be-removed modal.

// Section
// A titled block that is READ-ONLY by default with a right-aligned "Edit" button
// (shown only when `canEdit` and not already editing). Renders `children` (read
// view) by default; when `editing` it renders `editChildren` + Save/Cancel. The
// caller owns the `editing` boolean (per-section state). Used in the detail drawers
// so info shows read-first and each section is edited independently.
/**
 * One unit of work inside a single save. `run` throws to fail; `label` names the part for the
 * user, so a partial failure can say WHICH part did not save.
 */
export interface SaveStep {
  label: string
  /** Skip entirely when false — an untouched section must not fire a request. */
  dirty: boolean
  run: () => Promise<void>
}

/**
 * Run every dirty step, then report. Deliberately does NOT stop at the first failure.
 *
 * These steps are separate HTTP requests with no transaction behind them, so there is no rollback
 * to offer: by the time step 2 fails, step 1 is already committed on the server. Aborting would
 * leave the same partial state AND silently skip work the user asked for. So every step is
 * attempted and the caller is told exactly which parts landed and which did not — a partial save
 * the user can see beats a partial save dressed up as an abort.
 */
export async function runSaveSteps(steps: SaveStep[]): Promise<{ saved: string[]; failed: { label: string; error: string }[] }> {
  const saved: string[] = []
  const failed: { label: string; error: string }[] = []
  for (const step of steps) {
    if (!step.dirty) continue
    try {
      await step.run()
      saved.push(step.label)
    } catch (e) {
      failed.push({ label: step.label, error: e instanceof Error ? e.message : String(e) })
    }
  }
  return { saved, failed }
}

export function Section({ title, editing, onEdit, onCancel, onSave, canEdit = true, children, editChildren, labels, hideActions }: {
  title: string
  editing: boolean
  onEdit: () => void
  onCancel: () => void
  onSave: () => void
  canEdit?: boolean
  children: React.ReactNode
  editChildren: React.ReactNode
  labels?: { edit: string; save: string; cancel: string }
  /** Parent owns edit mode and supplies ONE save for the whole form — this section renders no
   *  Edit button and no Save/Cancel row. Used by drawers that save everything at once. */
  hideActions?: boolean
}) {
  const l = labels ?? { edit: 'Edit', save: 'Save', cancel: 'Cancel' }
  const isMobile = useIsMobile()
  return (
    <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12, gap: 8 }}>
        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-tertiary)', letterSpacing: '0.07em', textTransform: 'uppercase' }}>{title}</div>
        {canEdit && !editing && !hideActions && (
          <button data-agx-write type="button" onClick={onEdit} style={{
            display: 'inline-flex', alignItems: 'center', gap: 5, padding: isMobile ? '0 12px' : '5px 10px',
            minHeight: isMobile ? 40 : undefined, borderRadius: 7,
            border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-secondary)',
            fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
          }}><Pencil size={12} /> {l.edit}</button>
        )}
      </div>
      {editing ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {editChildren}
          {/* Not rendered at all when the parent owns the save — `display: none` would leave two
              phantom Save buttons per drawer in the DOM and the accessibility tree.
              column-reverse puts Save above Cancel visually while keeping Cancel first in the
              DOM, so the thumb lands on the confirming action, not the discarding one. */}
          {!hideActions && (
          <div style={{
            display: 'flex', gap: 8, justifyContent: 'flex-end',
            flexDirection: isMobile ? 'column-reverse' : 'row',
          }}>
            {/* No `.ag-tap` here, deliberately: a full-width form action is the case that class
                excludes — it SHOULD be 44px of paint, not a thin bar the width of the drawer. */}
            <button type="button" onClick={onCancel} style={{
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6,
              padding: isMobile ? '0 12px' : '7px 12px', minHeight: isMobile ? 44 : undefined,
              width: isMobile ? '100%' : undefined, borderRadius: 7,
              border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-secondary)',
              fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
            }}>{l.cancel}</button>
            <button data-agx-write type="button" onClick={onSave} style={{
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6,
              padding: isMobile ? '0 14px' : '8px 14px', minHeight: isMobile ? 44 : undefined,
              width: isMobile ? '100%' : undefined, borderRadius: 7,
              border: '1px solid var(--anthropic-orange)', background: 'var(--anthropic-orange-dim)', color: 'var(--anthropic-orange)',
              fontSize: 12.5, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
            }}><Check size={14} /> {l.save}</button>
          </div>
          )}
        </div>
      ) : children}
    </div>
  )
}

export function SectionHeader({ label }: { label: string }) {
  return (
    <div style={{
      fontSize: 11, fontWeight: 700, color: 'var(--text-tertiary)',
      letterSpacing: '0.07em', textTransform: 'uppercase', marginBottom: 14,
    }}>
      {label}
    </div>
  )
}

export function Divider() {
  return <div style={{ height: 1, background: 'var(--border)', margin: '20px 0' }} />
}

export function TabSelect<T extends string>({
  write = false, options, value, onChange, accent = 'var(--anthropic-orange)', buttonMinHeight, wrap = false,
}: {
  write?: boolean
  options: { value: T; label: string }[]
  value: T
  onChange: (v: T) => void
  accent?: string
  buttonMinHeight?: number
  /** Independent wrapping chips when options cannot fit in a single segmented row. */
  wrap?: boolean
}) {
  return (
    <div style={{ display: 'inline-flex', width: 'fit-content', ...(wrap ? { maxWidth: '100%' } : {}), flexWrap: wrap ? 'wrap' : 'nowrap', gap: wrap ? 6 : 0, border: wrap ? 'none' : '1px solid var(--border)', borderRadius: 6, overflow: 'hidden' }}>
      {options.map((opt, i) => {
        const active = opt.value === value
        return (
          <button data-agx-write={write ? true : undefined}
            key={opt.value}
            onClick={() => onChange(opt.value)}
            style={{
              padding: '5px 12px',
              fontSize: 12, fontWeight: active ? 700 : 500,
              background: active ? `color-mix(in srgb, ${accent} 18%, transparent)` : 'transparent',
              color: active ? accent : 'var(--text-secondary)',
              ...(wrap
                ? { border: `1px solid ${active ? accent : 'var(--border)'}`, borderRadius: 7 }
                : { border: 'none', borderRight: i < options.length - 1 ? '1px solid var(--border)' : 'none' }),
              cursor: active ? 'default' : 'pointer',
              fontFamily: 'inherit',
              transition: 'background 0.15s, color 0.15s',
              whiteSpace: 'nowrap',
              ...(buttonMinHeight !== undefined ? { minHeight: buttonMinHeight } : {}),
            }}
          >
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}

export function PrefRow({ label, sub, children }: { label: string; sub?: string; children: React.ReactNode }) {
  return (
    // flexWrap: 'wrap' is a no-op whenever a row's label + children already fit on one line (every
    // existing caller) and only kicks in once they don't — e.g. a row with a select, a checkbox
    // and a save status, which sits right at the edge of a 390px
    // viewport. Wrapping there beats a silent horizontal overflow.
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14, gap: 12, flexWrap: 'wrap' }}>
      <div>
        <div style={{ fontSize: 13, color: 'var(--text-secondary)', fontWeight: 500 }}>{label}</div>
        {sub && <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 2 }}>{sub}</div>}
      </div>
      {children}
    </div>
  )
}

export function Toggle({ write = true, on, onToggle, disabled, label, targetSize, text }: {
  write?: boolean
  on: boolean; onToggle: () => void; disabled?: boolean
  /** Full interactive size; the inner pill retains its 34×20 appearance. */
  targetSize?: number
  text?: string
  /** Names the switch for assistive tech; given, the button is announced as a switch with its state. */
  label?: string
}) {
  return (
    <button data-agx-write={write ? true : undefined}
      onClick={() => { if (!disabled) onToggle() }}
      disabled={disabled}
      {...(label ? { role: 'switch', 'aria-checked': on, 'aria-label': label } : {})}
      aria-disabled={disabled || undefined}
      className="ag-switch"
      style={{
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6,
        minWidth: targetSize ?? 34, minHeight: targetSize ?? 20, border: 'none', background: 'transparent',
        cursor: disabled ? 'not-allowed' : 'pointer', padding: 0, flexShrink: 0,
        color: 'var(--text-tertiary)', fontSize: 11.5, opacity: disabled ? 0.5 : 1,
      }}
    >
      <span aria-hidden style={{ position: 'relative', display: 'inline-block', width: 34, height: 20, borderRadius: 10,
        background: on ? 'var(--anthropic-orange)' : 'var(--text-tertiary)', transition: 'background 0.2s', flexShrink: 0 }}>
      <span style={{
        position: 'absolute', top: 3, left: on ? 17 : 3,
        width: 14, height: 14, borderRadius: '50%', background: '#fff',
        transition: 'left 0.2s', boxShadow: '0 1px 3px rgba(0,0,0,0.3)',
      }} />
      </span>
      {text && <span aria-hidden>{text}</span>}
    </button>
  )
}

/**
 * The whole row is the control — one `<button>`, never a nested `<button>`.
 *
 * `.ag-settings button { min-height: 44px }` (index.css) already deforms `Toggle` on mobile (see
 * its own comment above); putting a `Toggle` INSIDE a row-sized button would additionally nest a
 * `<button>` inside a `<button>`, which is invalid HTML and behaves unpredictably (focus order,
 * double activation on some browsers/AT). So the whole row is one real button — `role="switch"` +
 * `aria-checked` carry the semantics — and the switch pill is a plain `<span aria-hidden>` drawn
 * inside it, purely visual. Follows `Checkbox` above: same problem ("the entire row is the
 * control"), same reason a `<label>` wrapper doesn't work here either (a label only forwards
 * clicks to a real form control, never to an element carrying an ARIA role).
 */
export function RowSwitch({ write = true, on, onToggle, label, sub, icon, disabled, dimmed, wrap = false }: {
  write?: boolean
  on: boolean
  onToggle: () => void
  label: string
  sub?: string
  icon?: React.ReactNode
  disabled?: boolean
  wrap?: boolean
  /** Renders the row de-emphasized with a struck-through label — the picker's "blocked
   *  repository" state. Deliberately not colour-only: a reader who cannot distinguish the
   *  on/off pill colour still sees the strikethrough and the lower opacity. */
  dimmed?: boolean
}) {
  return (
    <button data-agx-write={write ? true : undefined}
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={onToggle}
      style={{
        display: 'flex', alignItems: 'center', gap: 10,
        minHeight: 48, width: '100%', boxSizing: 'border-box',
        padding: '0 2px',
        border: 'none', background: 'transparent', textAlign: 'left',
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.5 : 1,
        fontFamily: 'inherit',
      }}
    >
      {icon && <span style={{ display: 'flex', flexShrink: 0, color: 'var(--text-tertiary)' }}>{icon}</span>}
      <span style={{ flex: 1, minWidth: 0 }}>
        <div style={{
          fontSize: 13, fontWeight: 500, color: 'var(--text-primary)',
          textDecoration: dimmed ? 'line-through' : 'none',
          opacity: dimmed ? 0.55 : 1,
          overflow: wrap ? undefined : 'hidden', textOverflow: wrap ? undefined : 'ellipsis', whiteSpace: wrap ? 'normal' : 'nowrap', overflowWrap: wrap ? 'anywhere' : undefined,
        }}>{label}</div>
        {sub && (
          <div style={{
            fontSize: wrap ? 13 : 11, color: wrap ? 'var(--text-secondary)' : 'var(--text-tertiary)', marginTop: 1,
            opacity: dimmed ? 0.55 : 1,
            overflow: wrap ? undefined : 'hidden', textOverflow: wrap ? undefined : 'ellipsis', whiteSpace: wrap ? 'normal' : 'nowrap', overflowWrap: wrap ? 'anywhere' : undefined,
          }}>{sub}</div>
        )}
      </span>
      <span
        aria-hidden
        style={{
          // A plain `<span>`, not a `<button>` — never a nested control (see the doc comment
          // above) — so the `.ag-settings button` 44px rule cannot reach it and it needs no
          // `.ag-switch` opt-out of its own.
          position: 'relative', width: 34, height: 20, borderRadius: 10, flexShrink: 0,
          background: on ? 'var(--anthropic-orange)' : 'var(--text-tertiary)',
          transition: 'background 0.2s',
        }}
      >
        <span style={{
          position: 'absolute', top: 3, left: on ? 17 : 3,
          width: 14, height: 14, borderRadius: '50%', background: '#fff',
          transition: 'left 0.2s', boxShadow: '0 1px 3px rgba(0,0,0,0.3)',
        }} />
      </span>
    </button>
  )
}

/**
 * A small coloured dot for connection/health state. Never the ONLY carrier of meaning — every
 * card that renders one also states the status in words next to it, so this is decorative,
 * not the label. Colours map to the app's existing status vocabulary (index.css): green for ok,
 * the orange accent for warn (the same colour `ScopeNote`'s `AlertTriangle` uses), red for error,
 * and the tertiary text colour for unknown — never an invented hex.
 */
export function StatusDot({ state, size = 8 }: {
  state: 'ok' | 'warn' | 'error' | 'unknown'
  size?: number
}) {
  const color = {
    ok: 'var(--accent-green)',
    warn: 'var(--anthropic-orange)',
    error: 'var(--accent-red)',
    unknown: 'var(--text-tertiary)',
  }[state]
  return (
    <span
      aria-hidden
      style={{
        display: 'inline-block', width: size, height: size, borderRadius: '50%',
        background: color, flexShrink: 0,
      }}
    />
  )
}

/**
 * A labeled text/password field. Moved verbatim from `TeamSettings.tsx` (which declared it
 * privately) so every settings page can share one implementation.
 *
 * Deliberately has NO inline mobile `fontSize` override. `index.css` already carries a global
 * iOS-zoom guard (`@media (max-width: 767px) { input:not([type=checkbox])..., textarea, select {
 * font-size: 16px !important } }`) that covers every text/password `<input>` in the app, this one
 * included — adding an inline 16px here would be dead code that reads like a live requirement.
 */
export function FieldInput({
  label, sub, value, onChange, onBlur, min, step, invalid, describedBy, unit, type = 'text', placeholder, disabled, autoComplete, maxLength, autoFocus, mono, inputMode, spellCheck, hideLabel, isMobile = false, minHeight, hideReveal, masked,
}: {
  label: string
  minHeight?: number
  hideReveal?: boolean
  sub?: string
  value: string
  onChange: (v: string) => void
  onBlur?: () => void
  min?: number
  step?: number | 'any'
  invalid?: boolean
  describedBy?: string
  unit?: string
  type?: 'text' | 'password' | 'number'
  isMobile?: boolean
  placeholder?: string
  disabled?: boolean
  autoComplete?: string
  maxLength?: number
  autoFocus?: boolean
  /** Monospace value (a secret, a code). */
  mono?: boolean
  inputMode?: React.HTMLAttributes<HTMLInputElement>['inputMode']
  spellCheck?: boolean
  /** Keep the label for screen readers only (the field already carries it as `aria-label`). */
  hideLabel?: boolean
  /**
   * Hide the value like a password WITHOUT being one: a `type="password"` field makes the browser
   * offer to save a one-time code as a password. The field stays `type="text"`, the glyphs are
   * discs, and password managers are told to keep out.
   */
  masked?: boolean
}) {
  // A hidden field the user cannot proof-read is where a mistyped token or password becomes a
  // failure somewhere else entirely; the reveal is the same control every other form here uses.
  const [shown, setShown] = useState(false)
  return (
    <div style={{ marginBottom: hideLabel ? 0 : 14 }}>
      {!hideLabel && <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 2 }}>{label}</div>}
      {sub && <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginBottom: 5 }}>{sub}</div>}
      <div style={{ position: 'relative', display: 'flex', flexDirection: 'column' }}>
      <input
        type={type === 'password' && shown ? 'text' : type}
        {...(masked ? { 'data-masked': shown ? 'shown' : 'hidden', 'data-1p-ignore': '', 'data-lpignore': 'true', 'data-bwignore': '', 'data-form-type': 'other', autoCapitalize: 'off', autoCorrect: 'off' } : {})}
        value={value}
        min={min}
        step={step}
        aria-invalid={invalid}
        aria-describedby={describedBy}
        placeholder={placeholder}
        onChange={e => onChange(e.target.value)}
        disabled={disabled}
        readOnly={disabled}
        autoComplete={autoComplete}
        maxLength={maxLength}
        autoFocus={autoFocus}
        inputMode={inputMode}
        spellCheck={spellCheck}
        aria-label={unit ? `${label} (${unit})` : label}
        style={{
          width: '100%', boxSizing: 'border-box', minHeight: minHeight ?? (isMobile ? 44 : undefined),
          padding: '7px 10px',
          ...((type === 'password' || masked) && !hideReveal ? { paddingRight: REVEAL_PAD } : unit ? { paddingRight: 76 } : null),
          ...(masked && !shown ? { WebkitTextSecurity: 'disc' } as React.CSSProperties : null),
          background: 'var(--bg-elevated)',
          border: '1px solid var(--border)',
          borderRadius: 7,
          fontSize: 13,
          fontFamily: mono ? 'var(--font-mono, ui-monospace, monospace)' : 'inherit',
          color: 'var(--text-primary)',
          outline: 'none',
          transition: 'border-color 0.15s',
          ...(disabled ? { opacity: 0.6, cursor: 'not-allowed' } : {}),
        }}
        onFocus={e => { if (!disabled) e.currentTarget.style.borderColor = 'var(--anthropic-orange)' }}
        onBlur={e => { e.currentTarget.style.borderColor = 'var(--border)'; onBlur?.() }}
      />
      {unit && <span aria-hidden="true" style={{ position: 'absolute', right: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-secondary)', fontSize: 13, pointerEvents: 'none' }}>{unit}</span>}
      {(type === 'password' || masked) && !hideReveal && <RevealButton shown={shown} onToggle={() => setShown(v => !v)} />}
      </div>
    </div>
  )
}

/** FieldInput's multi-line twin: the same label, sub, border, radius, focus ring and type size. */
export function FieldTextarea({ label, sub, value, onChange, rows = 4, mono, maxLength, placeholder, autoComplete, spellCheck }: {
  label: string
  sub?: string
  value: string
  onChange: (v: string) => void
  rows?: number
  mono?: boolean
  maxLength?: number
  placeholder?: string
  autoComplete?: string
  spellCheck?: boolean
}) {
  return (
    <div style={{ marginBottom: 14 }}>
      <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 2 }}>{label}</div>
      {sub && <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginBottom: 5 }}>{sub}</div>}
      <textarea
        value={value} rows={rows} maxLength={maxLength} placeholder={placeholder} autoComplete={autoComplete} spellCheck={spellCheck}
        aria-label={label}
        onChange={e => onChange(e.target.value)}
        style={{
          width: '100%', boxSizing: 'border-box', padding: '7px 10px', resize: 'vertical', display: 'block',
          background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 7, fontSize: 13, lineHeight: 1.5,
          fontFamily: mono ? 'var(--font-mono, ui-monospace, monospace)' : 'inherit', color: 'var(--text-primary)', outline: 'none',
          transition: 'border-color 0.15s',
        }}
        onFocus={e => { e.currentTarget.style.borderColor = 'var(--anthropic-orange)' }}
        onBlur={e => { e.currentTarget.style.borderColor = 'var(--border)' }}
      />
    </div>
  )
}

/**
 * The dialog footer's buttons — the shape `ConfirmModal` draws, as one style for every dialog: an
 * outlined, muted SECONDARY (Cancel, Close), an orange PRIMARY (the app's accent, tinted), and a red
 * DANGER. 44px tall and full width on mobile; content-sized on desktop.
 */
export function dialogButtonStyle(kind: 'secondary' | 'primary' | 'danger', isMobile: boolean, disabled = false): React.CSSProperties {
  const base: React.CSSProperties = {
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6,
    padding: isMobile ? '0 14px' : '8px 14px', minHeight: isMobile ? 44 : undefined, width: isMobile ? '100%' : undefined,
    borderRadius: 7, fontSize: 12.5, fontWeight: 600, fontFamily: 'inherit', boxSizing: 'border-box',
    cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.45 : 1, whiteSpace: 'nowrap',
  }
  if (kind === 'secondary') return { ...base, border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-secondary)' }
  if (kind === 'danger') return { ...base, fontWeight: 700, border: '1px solid #ef4444', background: '#ef4444', color: '#fff' }
  return { ...base, fontWeight: 700, border: '1px solid var(--anthropic-orange)', background: 'var(--anthropic-orange-dim)', color: 'var(--anthropic-orange)' }
}

/** Standard action button, using the same styles as dialog actions. */
export function Button({ write = false, kind = 'secondary', style, disabled, type = 'button', ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { write?: boolean; kind?: 'secondary' | 'primary' | 'danger' }) {
  const isMobile = useIsMobile()
  return <button {...props} data-agx-write={write ? true : undefined} type={type} disabled={disabled} style={{ ...dialogButtonStyle(kind, isMobile, disabled), ...style }} />
}

/** The dialog footer row: right-aligned with an 8px gap; on mobile stacked, the primary on top. */
export function DialogActions({ children, start, sticky = false }: { children: React.ReactNode; start?: React.ReactNode; sticky?: boolean }) {
  const isMobile = useIsMobile()
  return (
    <div data-dialog-actions style={{
      display: 'flex', gap: 8, marginTop: 14, alignItems: isMobile ? 'stretch' : 'center',
      justifyContent: 'flex-end', flexDirection: isMobile ? 'column-reverse' : 'row', flexWrap: isMobile ? 'nowrap' : 'wrap',
      ...(sticky ? { position: 'sticky' as const, bottom: 0, flexShrink: 0, zIndex: 1, background: 'var(--bg-card)', padding: '8px 0 2px', boxShadow: '0 -8px 8px -8px rgba(0,0,0,0.35), 0 40px 0 var(--bg-card)' } : {}),
    }}>
      {start && <div style={{ marginRight: isMobile ? 0 : 'auto', display: 'flex', gap: 8, flexDirection: isMobile ? 'column' : 'row' }}>{start}</div>}
      {children}
    </div>
  )
}

/**
 * A checkbox whose ENTIRE row — box and label — is the control.
 *
 * This used to be a `<label>` wrapping a `div[role=checkbox]`, with the click handler on the inner
 * div only. A `<label>` forwards clicks solely to a real form control (`<input>`/`<select>`/…), and
 * never to a div with an ARIA role — so clicking the text did nothing, which is the one thing every
 * user expects a checkbox label to do. Making the row itself the single focusable control fixes the
 * label click, keyboard and the touch target in one shape, instead of syncing two elements.
 */
export function Checkbox({ write = false, checked, onChange, label, disabled, ariaLabel }: {
  write?: boolean
  checked: boolean
  onChange: (checked: boolean) => void
  label: string
  disabled?: boolean
  /** The accessible name when `label` is empty because the row draws its own (a picker row). */
  ariaLabel?: string
  /** Render the panel open, for the static-markup test that pins `position: fixed`. */
  defaultOpenForTest?: boolean
}) {
  const isMobile = useIsMobile()
  const toggle = (e: React.SyntheticEvent) => {
    if (disabled) return
    // Checkboxes sit inside clickable RecordCards (as `leading`), where bubbling would toggle the
    // row AND open the drawer behind it from a single tap.
    e.stopPropagation()
    onChange(!checked)
  }
  return (
    <div data-agx-write={write ? true : undefined}
      role="checkbox"
      aria-checked={checked}
      aria-label={label ? undefined : ariaLabel}
      aria-disabled={disabled || undefined}
      tabIndex={disabled ? -1 : 0}
      onClick={toggle}
      onKeyDown={e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); toggle(e) } }}
      style={{
        display: 'inline-flex', alignItems: 'center', gap: 8,
        fontSize: 12, color: 'var(--text-secondary)',
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.5 : 1,
        // Only on mobile: a 44px row on desktop turns a list of checkboxes into a stack of bars.
        minHeight: isMobile ? 44 : undefined,
      }}
    >
      <CheckboxBox checked={checked} />
      {label && <span>{label}</span>}
    </div>
  )
}

/**
 * The BOX of `Checkbox`, alone — for a row that is already a control of its own (the question
 * card's multi-select option is a button), where nesting a second focusable checkbox would put two
 * controls on one row. Same look, one definition.
 */
export function CheckboxBox({ checked }: { checked: boolean }) {
  return (
    <div
      aria-hidden
      style={{
        width: 16, height: 16, borderRadius: 4, flexShrink: 0,
        border: `1px solid ${checked ? 'var(--anthropic-orange)' : 'var(--border)'}`,
        background: checked ? 'var(--anthropic-orange)' : 'transparent',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        transition: 'all 0.15s',
      }}
    >
      {checked && (
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
          <path d="M2 6L5 9L10 3" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
    </div>
  )
}

/**
 * The single Edit / Save-Cancel footer for a drawer that saves EVERY section at once.
 *
 * Replaces the per-section Save: a form used to need one confirmation per field group, so changing
 * a machine's name, teams and owners meant three Edit→Save cycles. Here the whole form goes into
 * edit mode together and commits once.
 */
export function SaveBar({ editing, canEdit, dirty, busy, onEdit, onCancel, onSave, labels }: {
  editing: boolean
  canEdit: boolean
  /** Nothing changed → Save is inert, so a no-op cannot fire requests. */
  dirty: boolean
  busy?: boolean
  onEdit: () => void
  onCancel: () => void
  onSave: () => void
  labels: { edit: string; save: string; cancel: string; saving: string }
}) {
  const isMobile = useIsMobile()
  if (!canEdit) return null
  const base: React.CSSProperties = {
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6,
    minHeight: isMobile ? 44 : undefined, width: isMobile ? '100%' : undefined,
    borderRadius: 7, fontSize: 12.5, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
  }
  if (!editing) {
    return (
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 18 }}>
        <button data-agx-write type="button" onClick={onEdit} style={{
          ...base, padding: isMobile ? '0 14px' : '8px 14px',
          border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-secondary)',
        }}><Pencil size={13} /> {labels.edit}</button>
      </div>
    )
  }
  return (
    <div style={{
      display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 18,
      // Save above Cancel on mobile, while Cancel stays first in the DOM — the thumb should land
      // on the confirming action, not the discarding one.
      flexDirection: isMobile ? 'column-reverse' : 'row',
    }}>
      <button type="button" onClick={onCancel} disabled={busy} style={{
        ...base, padding: isMobile ? '0 12px' : '7px 12px',
        border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-secondary)',
        opacity: busy ? 0.5 : 1, cursor: busy ? 'not-allowed' : 'pointer',
      }}>{labels.cancel}</button>
      <button data-agx-write type="button" onClick={onSave} disabled={busy || !dirty} style={{
        ...base, padding: isMobile ? '0 14px' : '8px 14px',
        border: '1px solid var(--anthropic-orange)',
        background: 'var(--anthropic-orange-dim)', color: 'var(--anthropic-orange)',
        opacity: (busy || !dirty) ? 0.5 : 1,
        cursor: (busy || !dirty) ? 'not-allowed' : 'pointer',
      }}><Check size={14} /> {busy ? labels.saving : labels.save}</button>
    </div>
  )
}


/**
 * Where a popover should be drawn, in VIEWPORT coordinates.
 *
 * Both pickers used to draw their panel as a `position: absolute` child of the trigger. Inside the
 * settings Drawer — whose body is `overflowY: auto` — that panel is clipped by the scroll container,
 * so once the form had enough content to scroll, the panel opened into a box that cut it off. The
 * tag editor is where this bit: its pickers looked dead because the list was open and out of sight.
 *
 * They also chose their direction by measuring the WINDOW while the DRAWER was what clipped them, so
 * "there is room below" was being answered about the wrong box.
 *
 * `fixed` fixes both at once: no ancestor's overflow can clip it, and the viewport really is the box
 * it is measured against. The cost is that the panel no longer follows the trigger on scroll, which
 * is why the callers close on scroll rather than chasing it — a panel that drifts away from the row
 * it belongs to is worse than one that closed.
 */
export interface PopoverRect { left: number; top?: number; bottom?: number; width: number }

export function popoverPosition(rect: DOMRect, maxHeight: number, viewportHeight: number): PopoverRect {
  const below = viewportHeight - rect.bottom
  const dropUp = below < maxHeight && rect.top > below
  return dropUp
    ? { left: rect.left, bottom: viewportHeight - rect.top + 4, width: rect.width }
    : { left: rect.left, top: rect.bottom + 4, width: rect.width }
}

/**
 * PURE. The tallest a panel may be on the side `popoverPosition` chose: the room between the trigger and the screen
 * edge (8px margin), never above `maxHeight` and never below a usable 160px. Without it a 340px panel that flips up
 * on a 568px phone started above the screen and one that stays down ended below it, with its confirm button.
 */
export function popoverRoom(rect: DOMRect, pos: PopoverRect, maxHeight: number, viewportHeight: number): number {
  const room = pos.bottom !== undefined ? rect.top - 4 - 8 : viewportHeight - (rect.bottom + 4) - 8
  return Math.max(160, Math.min(maxHeight, room))
}

/** The style a popover panel gets. `position: fixed` is the load-bearing part — see popoverPosition. */
/**
 * Where a Select's open list is drawn: `document.body`, and above every modal. Portalled, because a
 * `position: fixed` element resolves against its nearest ancestor with a transform, filter or
 * `will-change` — so a list drawn INSIDE a moving Nay dock was positioned against the dock, the
 * outside-scroll rule then closed it, and the dock's settings screen could not be used (owner,
 * v2.80–2.81). In `body` no ancestor can capture it. Just under the magnifier layer
 * (2147483200), because a portalled list no longer inherits its modal's stacking context and
 * would otherwise open BEHIND a 2000–10000 overlay.
 */
export { PORTALLED_POPOVER_Z }

export function popoverStyle(pos: PopoverRect | null): React.CSSProperties {
  return {
    position: 'fixed',
    left: pos?.left ?? 0,
    ...(pos?.bottom !== undefined ? { bottom: pos.bottom } : { top: pos?.top ?? 0 }),
    width: 'max-content',
    minWidth: pos ? Math.min(pos.width, typeof window === 'undefined' || !Number.isFinite(window.innerWidth) ? pos.width : window.innerWidth - 16) : undefined,
    maxWidth: 'calc(100vw / var(--ui-zoom, 1) - 16px)',
    boxSizing: 'border-box',
    zIndex: 1200,
  }
}

/** Clamp after intrinsic sizing, before paint: a short trigger may open a much wider list. */
function usePopoverContentPosition(ref: React.RefObject<HTMLDivElement | null>, open: boolean, pos: PopoverRect | null) {
  React.useLayoutEffect(() => {
    const panel = ref.current
    if (!open || !pos || !panel) return
    const width = panel.getBoundingClientRect().width
    panel.style.left = `${Math.max(8, Math.min(pos.left, window.innerWidth - width - 8))}px`
  })
}

/** The synthetic value of the "create" row a creatable `Select` appends; never reaches `onChange`. */
const CREATE_ROW = '\u0000create'
/**
 * PURE. The typed text a creatable `Select` offers to create: null when nothing is typed or an option
 * with that label already exists (case-insensitive) — then it is a choice, not a creation.
 */
export function creatableName(typed: string, options: readonly { label: string }[]): string | null {
  const n = typed.trim()
  if (!n) return null
  return options.some(o => o.label.trim().toLowerCase() === n.toLowerCase()) ? null : n
}

export function Select({ write = false, value, onChange, options, placeholder, disabled, searchable, searchPlaceholder, defaultOpenForTest, creatable, control }: {
  /** Opt in for a persisted setting; filters and navigation stay unmarked. */
  write?: boolean
  /** Toolbar control: the app control height (32px desktop, 44px phone) instead of the roomy form field. */
  control?: boolean
  value: string
  onChange: (v: string) => void
  /** `disabled` greys an option out and blocks selection; `hint` says why, inline. */
  options: { value: string; label: string; disabled?: boolean; hint?: string }[]
  placeholder?: string
  disabled?: boolean
  /** Show a type-to-filter box in the popover. Defaults on when there are many options. */
  searchable?: boolean
  /** Placeholder for the type-to-filter box. English by default, per the project language rule. */
  searchPlaceholder?: string
  /** Render the panel open, for the static-markup test that pins `position: fixed`. */
  defaultOpenForTest?: boolean
  /**
   * Select-or-create: with text typed that matches no option, a last row `label(text)` appears and
   * picking it calls `onCreate(text)` (the caller creates, then selects). Forces the search box on.
   */
  creatable?: { label: (text: string) => string; onCreate: (text: string) => void }
}) {
  const [open, setOpen] = React.useState(Boolean(defaultOpenForTest))
  // Portalled only once mounted on a client: a static render (and its test) keeps the list inline.
  const [mounted, setMounted] = React.useState(false)
  React.useEffect(() => { setMounted(true) }, [])
  const [activeIndex, setActiveIndex] = React.useState(-1)
  const [query, setQuery] = React.useState('')
  const wrapperRef = React.useRef<HTMLDivElement>(null)
  const listRef = React.useRef<HTMLDivElement>(null)
  const searchRef = React.useRef<HTMLInputElement>(null)
  const isMobile = useIsMobile()
  // The panel is `position: fixed`, anchored to the trigger's viewport rect — see popoverPosition.
  // Absolute positioning made it a child of the Drawer's `overflowY: auto` body, which clipped it
  // as soon as the form was long enough to scroll.
  const [pos, setPos] = React.useState<PopoverRect | null>(null)
  const POPOVER_MAX_H = 280
  usePopoverContentPosition(listRef, open, pos)

  const showSearch = creatable ? true : (searchable ?? options.length > 8)
  const matched = (showSearch && query.trim())
    ? options.filter(o => o.label.toLowerCase().includes(query.trim().toLowerCase()))
    : options
  const toCreate = creatable ? creatableName(query, options) : null
  const filtered = toCreate && creatable ? [...matched, { value: CREATE_ROW, label: creatable.label(toCreate) }] : matched

  const selectedLabel = options.find(o => o.value === value)?.label ?? placeholder ?? ''
  const isEmpty = !value

  React.useEffect(() => {
    if (!open) return
    // "Inside" is the trigger's wrapper OR the list — the list is portalled out of the wrapper.
    const inside = (t: EventTarget | null) => {
      const n = t instanceof Node ? t : null
      return !!n && (!!wrapperRef.current?.contains(n) || !!listRef.current?.contains(n))
    }
    const handleClickOutside = (e: MouseEvent) => {
      if (wrapperRef.current && !inside(e.target)) {
        setOpen(false)
      }
    }
    // A fixed panel does not follow its trigger, so scrolling the PAGE (or any ancestor) would
    // leave it hanging beside a row that has moved — closing is the honest answer there. But this
    // listener is capture-phase on `window`, so it also fires when the panel's OWN option list
    // scrolls (e.g. scrolling down to reach an option past the fold, or a keyboard/assistive
    // scroll-into-view) — closing on that closed the panel before a click on a lower option could
    // ever land, making any option beyond the visible fold unreachable. Only close for a scroll
    // whose target is outside this component's own DOM subtree.
    const onScroll = (e: Event) => {
      if (wrapperRef.current && !inside(e.target)) setOpen(false)
    }
    document.addEventListener('mousedown', handleClickOutside)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onScroll)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onScroll)
    }
  }, [open])

  // An open list is an overlay of its own: it owns Escape above the dialog/drawer it sits in.
  useEscapeOwner(open, () => setOpen(false))

  // Keep the keyboard-highlighted option scrolled into view.
  React.useEffect(() => {
    if (!open || activeIndex < 0) return
    const el = listRef.current?.children[activeIndex] as HTMLElement | undefined
    el?.scrollIntoView({ block: 'nearest' })
  }, [open, activeIndex])

  const openMenu = () => {
    setQuery('')
    const i = options.findIndex(o => o.value === value)
    setActiveIndex(i >= 0 ? i : 0)
    const rect = wrapperRef.current?.getBoundingClientRect()
    if (rect) setPos(popoverPosition(rect, POPOVER_MAX_H, window.innerHeight))
    setOpen(true)
    if (showSearch) setTimeout(() => searchRef.current?.focus(), 0)
  }
  const handleToggle = () => {
    if (disabled) return
    if (open) setOpen(false)
    else openMenu()
  }

  const handleSelect = (optValue: string) => {
    if (optValue === CREATE_ROW && creatable && toCreate) { creatable.onCreate(toCreate); setOpen(false); setQuery(''); return }
    onChange(optValue)
    setOpen(false)
    setQuery('')
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault(); openMenu()
      }
      return
    }
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); setActiveIndex(i => Math.min(filtered.length - 1, i + 1)); break
      case 'ArrowUp': e.preventDefault(); setActiveIndex(i => Math.max(0, i - 1)); break
      case 'Home': e.preventDefault(); setActiveIndex(0); break
      case 'End': e.preventDefault(); setActiveIndex(filtered.length - 1); break
      case 'Enter':
      case ' ': {
        // Space types into the search box; only Enter selects.
        if (e.key === ' ' && showSearch) return
        e.preventDefault()
        const opt = filtered[activeIndex]
        if (opt && !opt.disabled) handleSelect(opt.value)
        break
      }
      case 'Tab': setOpen(false); break
    }
  }

  const portal = (node: React.ReactNode) =>
    mounted && typeof document !== 'undefined' ? createPortal(node, document.body) : node

  return (
    <div ref={wrapperRef} style={{ position: 'relative', width: '100%' }}>
      <button
        type="button"
        data-agx-write={write ? true : undefined}
        onClick={handleToggle}
        onKeyDown={handleKeyDown}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        style={{
          width: '100%',
          ...(control ? { height: isMobile ? 44 : 32, padding: '0 11px', boxSizing: 'border-box' as const } : { minHeight: isMobile ? 44 : undefined, padding: '8px 11px' }),
          background: 'var(--bg-elevated)',
          border: `1px solid ${open ? 'var(--anthropic-orange)' : 'var(--border)'}`,
          borderRadius: 8,
          fontSize: 13,
          color: isEmpty ? 'var(--text-tertiary)' : 'var(--text-primary)',
          fontFamily: 'inherit',
          textAlign: 'left',
          cursor: disabled ? 'not-allowed' : 'pointer',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          transition: 'border-color 0.15s',
          opacity: disabled ? 0.5 : 1,
        }}
        onMouseEnter={e => {
          if (!disabled && !open) {
            (e.currentTarget as HTMLButtonElement).style.borderColor = 'var(--anthropic-orange)'
          }
        }}
        onMouseLeave={e => {
          if (!disabled && !open) {
            (e.currentTarget as HTMLButtonElement).style.borderColor = 'var(--border)'
          }
        }}
      >
        <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {selectedLabel}
        </span>
        <svg
          width="12"
          height="12"
          viewBox="0 0 12 12"
          fill="none"
          style={{
            flexShrink: 0,
            transform: open ? 'rotate(180deg)' : 'rotate(0deg)',
            transition: 'transform 0.15s',
          }}
        >
          <path
            d="M3 4.5L6 7.5L9 4.5"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>

      {open && portal(
        <div
          ref={listRef}
          role="listbox"
          style={{
            ...popoverStyle(pos),
            ...(mounted ? { zIndex: PORTALLED_POPOVER_Z } : {}),
            background: 'var(--bg-card)',
            border: '1px solid var(--border)',
            borderRadius: 8,
            boxShadow: '0 8px 28px rgba(0,0,0,0.35)',
            maxHeight: POPOVER_MAX_H,
            overflowY: 'auto',
            padding: 4,
          }}
        >
          {showSearch && (
            <input
              ref={searchRef}
              value={query}
              onChange={e => { setQuery(e.target.value); setActiveIndex(0) }}
              onKeyDown={handleKeyDown}
              placeholder={searchPlaceholder ?? 'Search…'}
              style={{
                // `top: -4` cancels the list's own 4px padding: at `top: 0` the scrolled rows showed
                // through a 4px strip above the field.
                position: 'sticky', top: -4, zIndex: 1, width: '100%', boxSizing: 'border-box',
                margin: '0 0 4px', boxShadow: '0 -4px 0 var(--bg-card)', padding: isMobile ? '10px 9px' : '7px 9px', background: 'var(--bg-elevated)',
                border: '1px solid var(--border)', borderRadius: 6,
                // 16px minimum on mobile: below it, iOS Safari auto-zooms the viewport on focus.
                fontSize: isMobile ? 16 : 13,
                color: 'var(--text-primary)', outline: 'none', fontFamily: 'inherit',
              }}
            />
          )}
          {filtered.length === 0 && (
            <div style={{ padding: '8px 10px', fontSize: 12.5, color: 'var(--text-tertiary)' }}>—</div>
          )}
          {filtered.map((opt, idx) => {
            const isSelected = opt.value === value
            const isActive = idx === activeIndex
            return (
              <div
                key={opt.value}
                data-agx-write={write ? true : undefined}
                role="option"
                aria-selected={isSelected}
                aria-disabled={opt.disabled}
                title={opt.hint}
                onClick={() => { if (!opt.disabled) handleSelect(opt.value) }}
                onMouseEnter={() => setActiveIndex(idx)}
                style={{
                  padding: isMobile ? '11px 12px' : '8px 10px',
                  minHeight: isMobile ? 44 : 32,
                  boxSizing: 'border-box',
                  borderRadius: 6,
                  fontSize: 13,
                  cursor: opt.disabled ? 'not-allowed' : 'pointer',
                  opacity: opt.disabled ? 0.45 : 1,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  color: (isActive || isSelected) ? 'var(--anthropic-orange)' : 'var(--text-primary)',
                  background: isActive ? 'var(--anthropic-orange-dim)' : 'transparent',
                  transition: 'background 0.1s, color 0.1s',
                }}
              >
                <span style={{ flex: 1, whiteSpace: 'nowrap' }}>{opt.label}</span>
                {opt.hint && (
                  <span style={{ fontSize: 11, color: 'var(--text-tertiary)', whiteSpace: 'nowrap' }}>{opt.hint}</span>
                )}
                {isSelected && (
                  <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                    <path
                      d="M3 7L6 10L11 4"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                )}
              </div>
            )
          })}
        </div>,
      )}
    </div>
  )
}

/**
 * MultiPicker — a Select-shaped trigger that opens a search + checkbox panel.
 *
 * Replaces the pair "single-value Select + a separate bulk button": one control lets the user
 * search, tick one, or tick several, and decide which they wanted only after seeing the list.
 * Values are committed on the confirm button, so a mis-tick costs nothing until then.
 *
 * The panel flips above the trigger when there is no room below (same measurement as Select) and
 * uses 44px rows and a 16px search input on mobile, so it stays usable on a phone.
 */
export function MultiPicker({
  write = false,
  options, onCommit, placeholder, searchPlaceholder, confirmLabel, selectAllLabel, emptyLabel, disabled,
  defaultOpenForTest, panelMinWidth, tall,
}: {
  write?: boolean
  /**
   * Default trigger = the app's control height (32px desktop, 44px phone), like every toolbar button and tab.
   * `tall` is the explicit opt-in for a roomy FORM field (44px on desktop too, like the form `Select`).
   */
  tall?: boolean
  /** `heading` draws a section title instead of a row (no box, never selectable); `hint` is the right-aligned count. */
  options: { value: string; label: string; disabled?: boolean; hint?: string; heading?: boolean }[]
  /** The list never opens narrower than this (px, capped to the screen): a trigger can be small, long titles are not. */
  panelMinWidth?: number
  /** Called with everything ticked when the user confirms. Never called with an empty list. */
  onCommit: (values: string[]) => void
  placeholder: string
  searchPlaceholder: string
  /** Receives the tick count, e.g. n => `Add ${n}`. */
  confirmLabel: (n: number) => string
  selectAllLabel: string
  emptyLabel: string
  disabled?: boolean
  /** Render the panel open, for the static-markup test that pins `position: fixed`. */
  defaultOpenForTest?: boolean
}) {
  const isMobile = useIsMobile()
  const [open, setOpen] = React.useState(Boolean(defaultOpenForTest))
  const [picked, setPicked] = React.useState<string[]>([])
  const [query, setQuery] = React.useState('')
  // See popoverPosition: fixed, so the Drawer's scrolling body cannot clip it.
  const [pos, setPos] = React.useState<PopoverRect | null>(null)
  const [panelMaxH, setPanelMaxH] = React.useState(340)
  const wrapperRef = React.useRef<HTMLDivElement>(null)
  const searchRef = React.useRef<HTMLInputElement>(null)
  const panelRef = React.useRef<HTMLDivElement>(null)
  usePopoverContentPosition(panelRef, open, pos)
  const PANEL_MAX_H = 340
  // Ticking a checkbox reliably delivers a SECOND, browser-generated click to the trigger button
  // right after (same coordinates, no intervening mousedown/mouseup — verified with instrumented
  // listeners; the trigger sits in normal flow below/above a `position: fixed` popover, and picking
  // an option is enough to reflow the page under it). That phantom click hit the trigger's
  // open-if-closed/close-if-open toggle and closed the panel before the pick could ever be
  // committed — the FIRST option beyond the very top of the list was unreachable. Stamping every
  // pick and having the trigger ignore a click landing within the same tick is what a fixed-position
  // popover anchored to a trigger still in normal flow needs, regardless of why the browser
  // re-delivers the click.
  const lastPickAtRef = React.useRef(0)

  const filtered = React.useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? options.filter(o => `${o.label} ${o.value}`.toLowerCase().includes(q)) : options
  }, [options, query])

  const close = React.useCallback(() => { setOpen(false); setPicked([]); setQuery('') }, [])

  React.useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) close()
    }
    // Same reason as Select — and the same over-broad fix: this capture-phase listener also fires
    // when the panel's OWN checkbox list scrolls (it has to, to fit more than a handful of
    // options), which closed the whole picker the moment a user scrolled to reach — let alone
    // clicked — anything past the first screenful. Only close for a scroll outside this component.
    const onScroll = (e: Event) => {
      if (wrapperRef.current && (!(e.target instanceof Node) || !wrapperRef.current.contains(e.target))) close()
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onScroll)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onScroll)
    }
  }, [open, close])
  useEscapeOwner(open, close)

  const openPanel = () => {
    if (disabled) return
    const rect = wrapperRef.current?.getBoundingClientRect()
    if (rect) {
      const base = popoverPosition(rect, PANEL_MAX_H, window.innerHeight)
      const width = Math.min(window.innerWidth - 16, Math.max(base.width, panelMinWidth ?? 0))
      // Wider than its trigger: keep it on screen (a trigger near the right edge would push it off).
      setPos({ ...base, width, left: Math.max(8, Math.min(base.left, window.innerWidth - width - 8)) })
      setPanelMaxH(popoverRoom(rect, base, PANEL_MAX_H, window.innerHeight))
    }
    setOpen(true)
    setTimeout(() => searchRef.current?.focus(), 0)
  }

  const commit = () => {
    if (picked.length === 0) return
    onCommit(picked)
    close()
  }

  // Disabled rows can never be ticked, so "select all" is about the selectable ones only —
  // otherwise the box never reads as checked and the toggle looks broken.
  const selectable = filtered.filter(o => !o.disabled)
  const allShownPicked = selectable.length > 0 && selectable.every(o => picked.includes(o.value))

  return (
    <div ref={wrapperRef} style={{ position: 'relative', width: '100%' }}>
      <button data-agx-write={write ? true : undefined}
        type="button"
        onClick={() => {
          // See lastPickAtRef above — a click landing here within ~200ms of an in-panel pick is
          // the browser's phantom re-delivery, not a real second press on the trigger.
          if (Date.now() - lastPickAtRef.current < 200) return
          open ? close() : openPanel()
        }}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        style={{
          width: '100%', boxSizing: 'border-box',
          ...(tall ? { padding: '8px 11px', minHeight: 44 } : { padding: '0 11px', height: isMobile ? 44 : 32 }),
          background: 'var(--bg-elevated)',
          border: `1px solid ${open ? 'var(--anthropic-orange)' : 'var(--border)'}`,
          borderRadius: 8, fontSize: 13, color: 'var(--text-tertiary)', fontFamily: 'inherit',
          textAlign: 'left', cursor: disabled ? 'not-allowed' : 'pointer',
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
          opacity: disabled ? 0.5 : 1,
        }}
      >
        <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{placeholder}</span>
        <ChevronDown size={13} style={{ flexShrink: 0, transform: open ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s' }} />
      </button>

      {open && (
        <div
          ref={panelRef}
          role="listbox"
          style={{
            ...popoverStyle(pos),
            background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 8,
            boxShadow: '0 8px 28px rgba(0,0,0,0.35)', padding: 6,
            display: 'flex', flexDirection: 'column', gap: 6, maxHeight: panelMaxH,
            // A wheel or a swipe on the panel stays on the panel: it must not chain to the sheet/page behind it, which
            // the outside-scroll rule above reads as "the page scrolled" and closes the picker (confirm unreachable).
            overscrollBehavior: 'contain', overflow: 'hidden', touchAction: 'pan-y',
          }}
        >
          <input
            ref={searchRef}
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={searchPlaceholder}
            style={{
              width: '100%', boxSizing: 'border-box', padding: isMobile ? '10px 9px' : '7px 9px',
              background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 6,
              fontSize: isMobile ? 16 : 13, color: 'var(--text-primary)', outline: 'none', fontFamily: 'inherit',
            }}
          />
          {filtered.length > 1 && (
            <div style={{ display: 'flex', alignItems: 'center', minHeight: isMobile ? 44 : 30, paddingLeft: 2 }}>
              <Checkbox write={write}
                checked={allShownPicked}
                onChange={c => { lastPickAtRef.current = Date.now(); setPicked(c ? filtered.filter(o => !o.disabled).map(o => o.value) : []) }}
                label={selectAllLabel}
              />
            </div>
          )}
          <div style={{ overflow: 'auto', overscrollBehavior: 'contain', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
            {filtered.length === 0 && (
              <span style={{ fontSize: 12, color: 'var(--text-tertiary)', padding: '8px 4px' }}>{emptyLabel}</span>
            )}
            {filtered.map(o => {
              // A section heading ("Recentes", "Todas as tarefas") is a title, not a row: no box to tick, no overlap with the rows it heads.
              if (o.heading) {
                return <div key={o.value} data-multipicker-heading style={{ padding: '8px 4px 2px', fontSize: 11, fontWeight: 600, color: 'var(--text-tertiary)', letterSpacing: '.04em' }}>{o.label}</div>
              }
              const toggleRow = (c: boolean) => { if (o.disabled) return; lastPickAtRef.current = Date.now(); setPicked(prev => c ? [...prev, o.value] : prev.filter(v => v !== o.value)) }
              const on = !o.disabled && picked.includes(o.value)
              return (
                <div key={o.value}
                  title={o.label}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 8, minHeight: isMobile ? 44 : 32, paddingLeft: 2, paddingRight: 4,
                    opacity: o.disabled ? 0.45 : 1, pointerEvents: o.disabled ? 'none' : undefined,
                  }}>
                  <Checkbox write={write} checked={on} onChange={toggleRow} label="" ariaLabel={o.label} />
                  {/* Intrinsic width keeps ordinary labels on one line; overlong rows scroll inside the viewport cap. */}
                  <span
                    data-agx-write={write ? true : undefined}
                    onClick={() => toggleRow(!on)}
                    style={{
                      flex: '1 0 auto', fontSize: 12, lineHeight: 1.3, color: 'var(--text-secondary)', cursor: 'pointer',
                      whiteSpace: 'nowrap',
                    }}
                  >{o.label}</span>
                  {o.hint && <span style={{ fontSize: 11, color: 'var(--text-tertiary)', whiteSpace: 'nowrap', flexShrink: 0, marginLeft: 'auto' }}>{o.hint}</span>}
                </div>
              )
            })}
          </div>
          <button
            type="button"
            data-agx-write={write ? true : undefined}
            onClick={commit}
            disabled={picked.length === 0}
            style={{
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6,
              padding: '0 14px', minHeight: 44, borderRadius: 7,
              border: '1px solid var(--anthropic-orange)', background: 'var(--anthropic-orange-dim)',
              color: 'var(--anthropic-orange)', fontSize: 12.5, fontWeight: 600,
              cursor: picked.length === 0 ? 'not-allowed' : 'pointer', fontFamily: 'inherit',
              opacity: picked.length === 0 ? 0.5 : 1,
            }}
          >
            {confirmLabel(picked.length)}
          </button>
        </div>
      )}
    </div>
  )
}
