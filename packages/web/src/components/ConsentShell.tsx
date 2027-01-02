import React from 'react'
import { Globe } from 'lucide-react'
import { ModalPortal } from './ModalPortal'

interface Props {
  lang: string
  onLangChange?: (lang: 'pt' | 'en') => void
  badge: React.ReactNode
  title: string
  /** An extra control at the right of the header, after the language toggle (e.g. a close button). */
  corner?: React.ReactNode
  testId?: string
  children: React.ReactNode
}

/** The one shell of a consent question: overlay, card, badge, language toggle and title. */
export function ConsentShell({ lang, onLangChange, badge, title, corner, testId, children }: Props) {
  return (
    <ModalPortal z={10000}><div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-testid={testId}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10000,
        background: 'rgba(0,0,0,0.78)',
        backdropFilter: 'blur(6px)',
        WebkitBackdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 560,
          background: 'var(--bg-surface)',
          border: '1px solid var(--border)',
          borderRadius: 'var(--radius-lg)',
          boxShadow: 'var(--shadow-elevated)',
          padding: 28,
          maxHeight: 'calc(90vh / var(--ui-zoom, 1))',
          overflowY: 'auto',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 14 }}>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 11,
              fontWeight: 700,
              textTransform: 'uppercase',
              letterSpacing: 0.5,
              color: 'var(--anthropic-orange)',
              background: 'var(--anthropic-orange-dim)',
              padding: '4px 10px',
              borderRadius: 20,
            }}
          >
            {badge}
          </span>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {/* Language toggle */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 4,
                border: '1px solid var(--border)',
                borderRadius: 20,
                padding: '3px 4px 3px 8px',
              }}
            >
              <Globe size={13} style={{ color: 'var(--text-tertiary)' }} />
              {(['en', 'pt'] as const).map(l => {
                const active = (lang === 'pt' ? 'pt' : 'en') === l
                return (
                  <button
                    key={l}
                    onClick={() => onLangChange?.(l)}
                    style={{
                      fontSize: 11,
                      fontWeight: 700,
                      padding: '2px 8px',
                      borderRadius: 14,
                      border: 'none',
                      cursor: active ? 'default' : 'pointer',
                      background: active ? 'var(--anthropic-orange)' : 'transparent',
                      color: active ? '#fff' : 'var(--text-tertiary)',
                      fontFamily: 'inherit',
                    }}
                  >
                    {l === 'pt' ? 'PT' : 'EN'}
                  </button>
                )
              })}
            </div>
            {corner}
          </div>
        </div>

        <h2 style={{ fontSize: 20, fontWeight: 700, color: 'var(--text-primary)', margin: '0 0 14px', lineHeight: 1.25 }}>
          {title}
        </h2>

        {children}
      </div>
    </div></ModalPortal>
  )
}
