/**
 * PROTOTYPE ONLY (branch never merged). The genuinely new pieces of the proposals, and the bar that
 * switches between them. Everything else on the pages is the app's own component.
 */
import { useEffect, useId, useState, type ReactNode } from 'react'
import { useLocation, useNavigate, useOutletContext } from 'react-router-dom'
import { ArrowDownRight, ArrowUpRight, Crown, Monitor, Moon, Smartphone, Sun } from 'lucide-react'
import type { SurfaceHarnessId } from '@agentistics/core'
import { fmt } from '@agentistics/core'
import type { AppContext } from '../../lib/app-context'
import { useIsMobile } from '../../hooks/useIsMobile'
import { HARNESS_COLORS, HARNESS_LABELS } from '../../lib/harness'
import { HarnessMark } from '../../components/sessions/HarnessMark'
import { SegmentedTabs } from '../../components/nav/SegmentedTabs'
import { Pill } from '../../components/Pill'
import { nInt, type Racer } from './protoData'
import './proto.css'

const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** 0 → value once, easing out. Reduced motion shows the value at once. */
export function useCountUp(value: number, ms = 1300): number {
  const [v, set] = useState(() => (still() ? value : 0))
  useEffect(() => {
    if (still()) { set(value); return }
    let raf = 0
    const t0 = performance.now()
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / ms)
      set(value * (1 - Math.pow(1 - k, 4)))
      if (k < 1) raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [value, ms])
  return v
}

/** False on the first paint, true right after: bars and rings grow from zero. */
export function useGrown(): boolean {
  const [on, set] = useState(still)
  useEffect(() => { const r = requestAnimationFrame(() => requestAnimationFrame(() => set(true))); return () => cancelAnimationFrame(r) }, [])
  return on
}

/** NEW: the change against the period before. An arrow and a word, never colour alone. */
export function DeltaPill({ pct, suffix = 'que nos 30 dias antes' }: { pct: number | null; suffix?: string }) {
  if (pct === null) return null
  const up = pct >= 0
  const Icon = up ? ArrowUpRight : ArrowDownRight
  return <Pill tone={up ? 'ok' : 'muted'} nowrap={suffix === ''}><Icon size={12} />{nInt(Math.abs(pct))}% {up ? 'mais' : 'menos'}{suffix ? ` ${suffix}` : ''}</Pill>
}

/** NEW: the hero counter — one number the page opens with. */
export function HeroNumber({ value, unit }: { value: number; unit: string }) {
  const isMobile = useIsMobile()
  const v = useCountUp(value)
  return (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: isMobile ? 8 : 12, flexWrap: 'wrap' }}>
      <span className="proto-number" aria-label={`${nInt(value)} ${unit}`} style={{ fontSize: isMobile ? 64 : 92 }}>{nInt(v)}</span>
      <span style={{ fontSize: isMobile ? 20 : 26, fontWeight: 600, color: 'var(--text-secondary)' }}>{unit}</span>
    </div>
  )
}

/** NEW: a month in one stroke, for the foot of a StatCard. */
export function Spark({ data, color, height = 34 }: { data: readonly number[]; color: string; height?: number }) {
  const id = useId()
  if (data.length < 2) return null
  const max = Math.max(1, ...data)
  const pts = data.map((v, i) => [(i / (data.length - 1)) * 200, 38 - (v / max) * 34] as const)
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('')
  return (
    <svg viewBox="0 0 200 40" preserveAspectRatio="none" aria-hidden style={{ display: 'block', width: '100%', height }}>
      <defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={color} stopOpacity=".3" /><stop offset="1" stopColor={color} stopOpacity="0" /></linearGradient></defs>
      <path d={`${line}L200 40L0 40Z`} fill={`url(#${id})`} />
      <path d={line} fill="none" stroke={color} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

type RaceMetric = 'hours' | 'sessions' | 'tokens'
const RACE: { id: RaceMetric; label: string }[] = [{ id: 'hours', label: 'Horas' }, { id: 'sessions', label: 'Sessões' }, { id: 'tokens', label: 'Tokens' }]

/** NEW: the assistants race — each assistant's own mark rides the tip of its lane. */
export function AssistantsRace({ racers, compact = false }: { racers: readonly Racer[]; compact?: boolean }) {
  const isMobile = useIsMobile()
  const grown = useGrown()
  const [metric, setMetric] = useState<RaceMetric>('hours')
  const rows = [...racers].filter(r => r[metric] > 0).sort((a, b) => b[metric] - a[metric]).slice(0, compact ? 4 : 6)
  const max = Math.max(1, ...rows.map(r => r[metric]))
  const total = racers.reduce((n, r) => n + r[metric], 0) || 1
  const show = (v: number) => (metric === 'hours' ? `${v < 1 ? "<1" : nInt(v)} h` : metric === "sessions" ? nInt(v) : fmt(v))
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="proto-tabs" style={{ width: isMobile ? '100%' : 280 }}>
        <SegmentedTabs tabs={RACE} value={metric} onChange={setMetric} equal ariaLabel="Comparar assistentes por" />
      </div>
      <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: isMobile ? 14 : 10 }}>
        {rows.map((r, i) => {
          const color = HARNESS_COLORS[r.harness as SurfaceHarnessId] ?? 'var(--text-tertiary)'
          const lead = i === 0
          const mark = lead ? 28 : 22
          const share = (r[metric] / total) * 100
          const name = (
            <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: lead ? 700 : 500, color: 'var(--text-primary)', width: isMobile ? undefined : 112, flexShrink: 0 }}>
              {HARNESS_LABELS[r.harness as SurfaceHarnessId] ?? r.harness}{lead && <Crown size={13} style={{ color: 'var(--anthropic-orange)' }} aria-label="na frente" />}
            </span>
          )
          const figure = (
            <span style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'flex-end', gap: 8, width: isMobile ? undefined : 132, flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>
              <strong style={{ fontSize: lead ? 18 : 13, fontWeight: 700, color: 'var(--text-primary)' }}>{show(r[metric])}</strong>
              <span style={{ fontSize: 11, color: 'var(--text-tertiary)', width: 34, textAlign: 'right' }}>{share < 1 ? '<1' : nInt(share)}%</span>
            </span>
          )
          const lane = (
            <span style={{ position: 'relative', flex: 1, height: mark, borderRadius: 20, background: 'var(--bg-elevated)', minWidth: 0 }}>
              <span className="proto-lane" style={{
                position: 'absolute', inset: 0, right: 'auto', borderRadius: 20,
                width: grown ? `max(${mark}px, ${(r[metric] / max) * 100}%)` : mark,
                background: `linear-gradient(90deg, color-mix(in srgb, ${color} 10%, transparent), color-mix(in srgb, ${color} ${lead ? 75 : 55}%, transparent))`,
                display: 'flex', alignItems: 'center', justifyContent: 'flex-end',
              }}>
                <span style={{ width: mark, height: mark, borderRadius: '50%', display: 'grid', placeItems: 'center', background: 'var(--bg-card)', border: `1px solid ${color}`, boxSizing: 'border-box', flexShrink: 0 }}>
                  <HarnessMark harness={r.harness} size={lead ? 17 : 13} />
                </span>
              </span>
            </span>
          )
          return isMobile
            ? <li key={r.harness} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}><span style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>{name}{figure}</span><span style={{ display: 'flex' }}>{lane}</span></li>
            : <li key={r.harness} style={{ display: 'flex', alignItems: 'center', gap: 12 }}>{name}{lane}{figure}</li>
        })}
      </ol>
    </div>
  )
}

/** NEW: a round gauge. The caption says what a full circle means, so the ring is never decoration. */
export function RoundGauge({ value, show, label, full, fill, accent }: {
  value: number; show: (v: number) => string; label: string; full: string; fill: number; accent: string
}) {
  const id = useId()
  const isMobile = useIsMobile()
  const grown = useGrown()
  const v = useCountUp(value)
  const size = isMobile ? 132 : 164
  const R = 70, ARC = 2 * Math.PI * R * 0.75
  const pct = Math.max(0.02, Math.min(1, fill))
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, minWidth: 0, textAlign: 'center' }}>
      <div role="img" aria-label={`${label}: ${show(value)}. ${full}`} style={{ position: 'relative', width: size, height: size }}>
        <svg viewBox="0 0 164 164" width={size} height={size} style={{ transform: 'rotate(135deg)' }}>
          <defs><linearGradient id={id} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor={accent} stopOpacity=".35" /><stop offset="1" stopColor={accent} /></linearGradient></defs>
          <circle cx="82" cy="82" r={R} fill="none" stroke="var(--bg-elevated)" strokeWidth="10" strokeLinecap="round" strokeDasharray={`${ARC} 999`} />
          <circle className="proto-ring" cx="82" cy="82" r={R} fill="none" stroke={`url(#${id})`} strokeWidth="10" strokeLinecap="round" strokeDasharray={`${ARC} 999`} strokeDashoffset={grown ? ARC * (1 - pct) : ARC * 0.98} />
        </svg>
        <span aria-hidden style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', fontSize: isMobile ? 28 : 36, fontWeight: 700, letterSpacing: '-0.02em', color: 'var(--text-primary)', fontVariantNumeric: 'tabular-nums' }}>{show(v)}</span>
      </div>
      <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)', marginTop: -14 }}>{label}</span>
      <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)', lineHeight: 1.4, maxWidth: 180 }}>{full}</span>
    </div>
  )
}

/** A section heading the way the Sessions overview draws it. */
export function Kicker({ children }: { children: ReactNode }) {
  return <h2 style={{ margin: 0, fontSize: 12, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--text-tertiary)' }}>{children}</h2>
}

// ── The prototype's own bar ──

const OPTIONS = {
  visao: [{ id: 'a', label: 'A · Placar' }, { id: 'b', label: 'B · Manchete' }, { id: 'c', label: 'C · Cockpit' }],
  inicio: [{ id: 'a', label: 'A · Pergunte' }, { id: 'b', label: 'B · Mesa' }, { id: 'c', label: 'C · Nay' }],
} as const
const LANG_PT = 'pt' as const

/** The bar on top of every proposal, and the phone-width view (the same route, in a 390px frame). */
export function ProtoFrame({ screen, option, children }: { screen: 'visao' | 'inicio'; option: string; children: ReactNode }) {
  const ctx = useOutletContext<AppContext>()
  const nav = useNavigate()
  const { pathname, search } = useLocation()
  const isMobile = useIsMobile()
  const [phone, setPhone] = useState(false)
  const bare = new URLSearchParams(search).has('frame')
  // Two fragments of children reach here; the fragment itself draws nothing.
  const body = <div className="proto-rise" data-proto-ready={pathname} style={{ display: 'flex', flexDirection: 'column', gap: isMobile ? 14 : 20 }}>{children}</div>
  if (bare) return body
  const icon = (label: string, on: boolean, act: () => void, glyph: ReactNode) => (
    <button type="button" className="ag-tap-icon" aria-label={label} title={label} aria-pressed={on} onClick={act} style={{
      width: 34, height: 34, display: 'grid', placeItems: 'center', borderRadius: 8, cursor: 'pointer', flexShrink: 0,
      border: '1px solid var(--border)', background: on ? 'var(--anthropic-orange-dim)' : 'transparent', color: on ? 'var(--anthropic-orange)' : 'var(--text-secondary)',
    }}>{glyph}</button>
  )
  const setTheme = (theme: 'dark' | 'light') => ctx.savePreferences({ lang: LANG_PT, theme, currency: ctx.currency, cardOrder: ctx.cardOrder, cardPrecision: ctx.cardPrecision })
  return (
    <>
      <div className="proto-tabs" role="group" aria-label="Protótipo" style={{
        display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: isMobile ? 0 : 20,
        padding: 8, borderRadius: 'var(--radius-xl)', border: '1px dashed var(--border)', background: 'var(--bg-card)',
      }}>
        <div style={{ flex: '1 1 200px', maxWidth: isMobile ? undefined : 230 }}>
          <SegmentedTabs tabs={[{ id: 'inicio', label: 'Início' }, { id: 'visao', label: 'Visão geral' }]} value={screen} onChange={s => nav(`/proto/${s}/a`)} equal ariaLabel="Tela" />
        </div>
        <div style={{ flex: '2 1 280px' }}>
          <SegmentedTabs tabs={OPTIONS[screen]} value={option as 'a'} onChange={o => nav(`/proto/${screen}/${o}`)} equal ariaLabel="Opção" />
        </div>
        {icon(ctx.theme === 'dark' ? 'Ver no tema claro' : 'Ver no tema escuro', false, () => setTheme(ctx.theme === 'dark' ? 'light' : 'dark'), ctx.theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />)}
        {!isMobile && icon('Largura do computador', !phone, () => setPhone(false), <Monitor size={15} />)}
        {!isMobile && icon('Largura do celular (390)', phone, () => setPhone(true), <Smartphone size={15} />)}
      </div>
      {phone && !isMobile
        ? <iframe key={pathname + ctx.theme} title="Celular, 390 de largura" src={`${pathname}?frame=1`} style={{ width: 390, height: 844, alignSelf: 'center', border: '1px solid var(--border)', borderRadius: 'var(--radius-xl)', background: 'var(--bg-base)', boxShadow: 'var(--shadow-elevated)' }} />
        : body}
    </>
  )
}
