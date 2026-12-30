/** Small pieces shared by the cloud runner screens (RN.12). */
import { Cloud } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'
import { crt, type CRLang } from '../../lib/cloudRunnerText'

export type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'muted'
const TONE: Record<Tone, string> = {
  ok: '#10b981', warn: '#f59e0b', bad: '#ef4444', info: '#3b82f6', muted: 'var(--text-tertiary)',
}
const tint = (tone: Tone, pct: number) => `color-mix(in srgb, ${TONE[tone]} ${pct}%, transparent)`

export function Chip({ tone = 'muted', children, dot = true }: { tone?: Tone; children: ReactNode; dot?: boolean }) {
  return (
    <span data-tone={tone} style={{
      display: 'inline-flex', alignItems: 'center', gap: 5, padding: '2px 8px', borderRadius: 999, fontSize: 11,
      fontWeight: 600, whiteSpace: 'nowrap', color: TONE[tone], background: tint(tone, 12), border: `1px solid ${tint(tone, 35)}`,
    }}>
      {dot && <span aria-hidden style={{ width: 6, height: 6, borderRadius: '50%', background: TONE[tone] }} />}
      {children}
    </span>
  )
}

export function CloudTag({ lang }: { lang: CRLang }) {
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', gap: 4, padding: '1px 7px', borderRadius: 999, fontSize: 10.5, fontWeight: 700,
      color: 'var(--anthropic-orange)', background: 'var(--anthropic-orange-dim)', whiteSpace: 'nowrap',
    }}>
      <Cloud size={11} aria-hidden />{crt('cloud', lang)}
    </span>
  )
}

export function Note({ tone = 'muted', icon, children, actions, role = 'status' }: {
  tone?: Tone; icon: ReactNode; children: ReactNode; actions?: ReactNode; role?: 'status' | 'alert'
}) {
  return (
    <div role={role} data-note={tone} style={{
      display: 'flex', gap: 10, alignItems: 'flex-start', padding: '11px 13px', borderRadius: 10, marginBottom: 14, minWidth: 0,
      border: `1px solid ${tone === 'muted' ? 'var(--border)' : tint(tone, 35)}`,
      background: tone === 'muted' ? 'var(--bg-elevated)' : tint(tone, 8),
      color: 'var(--text-primary)', fontSize: 13, lineHeight: 1.55,
    }}>
      <span aria-hidden style={{ color: TONE[tone], flexShrink: 0, marginTop: 3 }}>{icon}</span>
      <div style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
        {children}
        {actions && <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>{actions}</div>}
      </div>
    </div>
  )
}

/** What an action answered. It scrolls itself into view: at 390 it would otherwise be born under the sticky footer. */
export function Status({ children }: { children: string }) {
  const ref = useRef<HTMLParagraphElement>(null)
  useEffect(() => { ref.current?.scrollIntoView?.({ block: 'center' }) }, [children])
  return <p ref={ref} role="status" style={{ margin: 0 }}>{children}</p>
}

export interface SlotItem { title: string; sub: string }

/** The workspace's slots: what each one is doing, and the free ones. */
export function SlotsCard({ lang, pool, items, footer, freeSub }: {
  lang: CRLang; pool: number; items: SlotItem[]; footer: string; freeSub?: string
}) {
  return (
    <div data-slots style={{ border: '1px solid var(--border)', borderRadius: 12, padding: 14, marginBottom: 14, background: 'var(--bg-card)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
        <strong style={{ fontSize: 13 }}>{crt('slotsTitle', lang)}</strong>
        <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>{crt('slotsCount', lang, { total: pool })}</span>
      </div>
      <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}>
        {Array.from({ length: pool }, (_, i) => {
          const item = items[i]
          return (
            <div key={i} data-slot={item ? 'used' : 'free'} style={{
              padding: '9px 11px', borderRadius: 9, minWidth: 0,
              border: `1px solid ${item ? 'var(--anthropic-orange)' : 'var(--border)'}`,
              background: item ? 'var(--anthropic-orange-dim)' : 'transparent',
            }}>
              <div style={{ fontSize: 12.5, fontWeight: item ? 700 : 500, color: item ? 'var(--text-primary)' : 'var(--text-secondary)', overflowWrap: 'anywhere' }}>
                {item ? item.title : crt('free', lang)}
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>{item ? item.sub : freeSub ?? crt('freeSub', lang)}</div>
            </div>
          )
        })}
      </div>
      <div style={{ marginTop: 10, fontSize: 11.5, color: 'var(--text-tertiary)' }}>{footer}</div>
    </div>
  )
}

export function Kv({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl style={{ display: 'grid', gridTemplateColumns: 'minmax(90px, max-content) 1fr', gap: '6px 14px', margin: 0, fontSize: 13 }}>
      {rows.map(([k, v]) => (
        <div key={k} style={{ display: 'contents' }}>
          <dt style={{ color: 'var(--text-tertiary)' }}>{k}</dt>
          <dd style={{ margin: 0, minWidth: 0, overflowWrap: 'anywhere' }}>{v}</dd>
        </div>
      ))}
    </dl>
  )
}

export const sessionName = (s: { title?: string; repo: string | null; id: string }): string =>
  s.title || (s.repo ? s.repo.split('/').pop()! : s.id)
