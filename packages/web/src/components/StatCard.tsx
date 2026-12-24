import React from 'react'
import { Info } from 'lucide-react'
import { PrecisionToggle } from './PrecisionToggle'
import { useIsMobile } from '../hooks/useIsMobile'
import { valueFontSize } from '../lib/statCardSize'

/**
 * Headline font size for a KPI value, scaled so the number stays readable as it grows.
 *
 * The size is measured on the NUMBER ONLY — any leading currency prefix is stripped first.
 * Measuring the whole string made the same amount render two steps smaller in English than in
 * Portuguese: "USD 16,611.61" (13 chars) crossed a threshold that "R$84.362,05" (11) did not,
 * purely because "USD " is two characters longer than "R$".
 */
interface StatCardProps {
  label: string
  value: string | number
  sub?: string
  icon: React.ReactNode
  accent?: string
  info?: {
    source: string
    formula?: string
    note?: string
  }
  onInfoClick?: () => void
  /** Native tooltip on the value itself — used where the headline number needs a qualifier that
   *  does not fit the sub-line (e.g. how a session's active time was measured). */
  valueTitle?: string
  /** Size the headline by THIS string instead of the rendered value. For a value that can be
   *  re-rendered in place (USD ⇄ BRL) pass the wider of the two, so the font never jumps. */
  sizeBasis?: string | number
  action?: React.ReactNode
  fullPrecision?: boolean
  onTogglePrecision?: () => void
  lang?: string
  /**
   * The figure is not known YET: draw a skeleton block where the value and its sub-line go, never a
   * number. The home KPIs are computed from the payload on screen, and the first one is a SUBSET
   * (`partialReason: 'slim' | 'quick'` — the newest sessions only, no git): a sum over it is a real
   * number that is simply wrong (commits, files, the streak), which then changes under the reader.
   */
  loading?: boolean
}

/** The skeleton block — the same grey rounded mask the app paints over a hidden name, pulsing. */
/** A shimmering placeholder for a figure that is not known yet. `inline` sits inside a line of text. */
export function SkeletonBlock({ width, height, inline = false }: { width: string; height: number; inline?: boolean }) {
  return (
    <span
      aria-hidden
      data-testid="skeleton-block"
      className="ag-name-mask ag-upd-shimmer"
      style={{ display: inline ? 'inline-block' : 'block', width, height, borderRadius: inline ? 4 : 6, verticalAlign: 'middle' }}
    />
  )
}

export function StatCard({ label, value, sub, icon, accent = 'var(--anthropic-orange)', info, onInfoClick, valueTitle, sizeBasis, action, fullPrecision, onTogglePrecision, lang, loading = false }: StatCardProps) {
  const isMobile = useIsMobile()
  // A skeleton offers nothing to act on: no precision toggle, no breakdown for a figure not known.
  const shownAction = loading ? undefined : action
  const togglePrecision = loading ? undefined : onTogglePrecision
  return (
    <div className="ag-stat-card" aria-busy={loading || undefined} data-loading={loading ? 'true' : undefined} style={{
      background: 'var(--bg-card)',
      border: '1px solid var(--border)',
      borderRadius: 'var(--radius-lg)',
      padding: isMobile ? '14px 14px' : '20px 22px',
      display: 'flex',
      flexDirection: 'column',
      gap: 12,
      position: 'relative',
      overflow: 'hidden',
      transition: 'border-color 0.2s, background 0.2s',
      height: '100%',
      boxSizing: 'border-box',
    }}
      onMouseEnter={e => {
        const el = e.currentTarget as HTMLDivElement
        el.style.borderColor = `${accent}40`
        el.style.background = 'var(--bg-card-hover)'
      }}
      onMouseLeave={e => {
        const el = e.currentTarget as HTMLDivElement
        el.style.borderColor = 'var(--border)'
        el.style.background = 'var(--bg-card)'
      }}
    >
      {/* Top accent line */}
      <div style={{
        position: 'absolute',
        top: 0, left: 0, right: 0,
        height: 2,
        background: `linear-gradient(90deg, ${accent}60, ${accent}10, transparent)`,
      }} />

      <div className="ag-stat-head" style={{ display: 'flex', alignItems: 'flex-start', flexDirection: 'column', gap: 6, minHeight: 54 }}>
        <span className="ag-stat-label" style={{ fontSize: 11, fontWeight: 500, color: 'var(--text-secondary)', letterSpacing: '0.05em', textTransform: 'uppercase', whiteSpace: 'nowrap' }}>
          {label}
        </span>
        <div className="ag-stat-ctrl" style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
          {shownAction}
          {togglePrecision && !isMobile && (
            <PrecisionToggle
              full={fullPrecision ?? false}
              accent={accent}
              onToggle={togglePrecision}
              lang={lang}
            />
          )}
          {info && (
            <button
              type="button"
              className="ag-tap-icon"
              aria-label={lang === 'pt' ? `Sobre ${label}` : `About ${label}`}
              onClick={onInfoClick}
              style={{
                width: 18, height: 18,
                borderRadius: '50%',
                background: 'transparent',
                border: 'none',
                cursor: onInfoClick ? 'pointer' : 'default',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                color: 'var(--text-tertiary)',
                padding: 0,
                transition: 'color 0.15s',
              }}
            >
              <Info size={13} />
            </button>
          )}
          <span className="ag-stat-icon" style={{
            width: 32, height: 32,
            borderRadius: 8,
            background: `${accent}18`,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            color: accent,
            flexShrink: 0,
          }}>
            {icon}
          </span>
        </div>
      </div>

      {loading ? (
        <div data-testid="stat-card-skeleton" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>
            {lang === 'pt' ? 'carregando' : 'loading'}
          </span>
          <SkeletonBlock width="55%" height={Math.round(valueFontSize('0000') * 1.05)} />
          <SkeletonBlock width="80%" height={12} />
        </div>
      ) : (
      <div>
        <div
          title={valueTitle}
          className="ag-stat-value-line"
          style={{
            fontSize: valueFontSize(sizeBasis ?? value),
            fontWeight: 700, color: 'var(--text-primary)', lineHeight: 1.15,
            wordBreak: 'break-all',
            cursor: valueTitle ? 'help' : undefined,
          }}
        >
          {value}
        </div>
        {sub && (
          // `pre-line` so a sub can be several short labelled lines instead of one run-on
          // sentence — a card that reports two different quantities has to name both.
          <div
            className="ag-stat-sub"
            style={{
              fontSize: 12, color: 'var(--text-tertiary)', marginTop: 4,
              whiteSpace: 'pre-line', overflowWrap: 'anywhere',
            }}
          >
            {sub}
          </div>
        )}
      </div>
      )}
    </div>
  )
}
