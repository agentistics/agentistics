/**
 * OfferCard — the compact offer at the top of the sessions list (idle review, Docker): an icon and a sentence, one
 * filled action, one quiet one and an ×. One shape, so two offers cannot drift.
 */
import type { ReactNode } from 'react'
import { X } from 'lucide-react'

export function OfferCard({ icon, children, primary, secondary, onClose, closeLabel, tap, testId }: {
  icon: ReactNode
  children: ReactNode
  primary: { label: string; onClick: () => void }
  secondary?: { label: string; onClick: () => void; write?: boolean }
  onClose: () => void
  closeLabel: string
  tap?: number
  testId?: string
}) {
  const height = tap ?? 30
  return (
    <div data-testid={testId} style={{
      display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 14,
      padding: '10px 11px', borderRadius: 10,
      background: 'var(--bg-elevated)', border: '1px solid var(--border-subtle)',
    }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 7 }}>
        <span style={{ display: 'inline-flex', flexShrink: 0, marginTop: 1 }}>{icon}</span>
        <span style={{ fontSize: 11.5, lineHeight: 1.4, color: 'var(--text-secondary)' }}>{children}</span>
      </div>
      <div style={{ display: 'flex', gap: 6 }}>
        <button
          type="button"
          onClick={primary.onClick}
          style={{
            flex: '1 1 auto', minWidth: 0, minHeight: height, padding: '0 8px', whiteSpace: 'nowrap',
            borderRadius: 8, cursor: 'pointer',
            border: '1px solid var(--anthropic-orange)', background: 'var(--anthropic-orange)',
            color: '#141414', fontFamily: 'inherit', fontSize: 11.5, fontWeight: 700,
          }}
        >
          {primary.label}
        </button>
        {secondary && <button
          data-agx-write={secondary.write ? true : undefined}
          type="button"
          onClick={secondary.onClick}
          style={{
            flex: '1 1 auto', minWidth: 0, minHeight: height, padding: '0 8px', whiteSpace: 'nowrap',
            borderRadius: 8, cursor: 'pointer',
            border: '1px solid var(--border-subtle)', background: 'transparent',
            color: 'var(--text-secondary)', fontFamily: 'inherit', fontSize: 11.5, fontWeight: 600,
          }}
        >
          {secondary.label}
        </button>}
        <button
          type="button"
          onClick={onClose}
          aria-label={closeLabel}
          title={closeLabel}
          style={{
            display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
            width: height, minHeight: height, padding: 0,
            borderRadius: 8, cursor: 'pointer',
            border: '1px solid var(--border-subtle)', background: 'transparent',
            color: 'var(--text-tertiary)', fontFamily: 'inherit',
          }}
        >
          <X size={13} />
        </button>
      </div>
    </div>
  )
}
