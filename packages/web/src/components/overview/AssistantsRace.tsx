/** The assistants race: one lane per assistant, its own mark riding the tip. Flat fills. */
import { useState } from 'react'
import { Crown } from 'lucide-react'
import { fmt, type SurfaceHarnessId } from '@agentistics/core'
import { useIsMobile } from '../../hooks/useIsMobile'
import { HARNESS_COLORS, HARNESS_LABELS } from '../../lib/harness'
import { nInt, type Racer } from '../../lib/overviewScope'
import { SegmentedTabs } from '../nav/SegmentedTabs'
import { HarnessMark } from '../sessions/HarnessMark'
import { useGrown } from './motion'

type Metric = 'hours' | 'sessions' | 'tokens'

export function AssistantsRace({ racers, lang }: { racers: readonly Racer[]; lang: 'pt' | 'en' }) {
  const pt = lang === 'pt'
  const isMobile = useIsMobile()
  const grown = useGrown()
  const [metric, setMetric] = useState<Metric>('hours')
  const rows = [...racers].filter(r => r[metric] > 0).sort((a, b) => b[metric] - a[metric]).slice(0, 6)
  const max = Math.max(1, ...rows.map(r => r[metric]))
  const total = racers.reduce((n, r) => n + r[metric], 0) || 1
  const show = (v: number) => (metric === 'hours' ? `${v < 1 ? '<1' : nInt(v, lang)} h` : metric === 'sessions' ? nInt(v, lang) : fmt(v))

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ width: isMobile ? '100%' : 280 }}>
        <SegmentedTabs<Metric>
          tabs={[{ id: 'hours', label: pt ? 'Horas' : 'Hours' }, { id: 'sessions', label: pt ? 'Sessões' : 'Sessions' }, { id: 'tokens', label: 'Tokens' }]}
          value={metric} onChange={setMetric} equal ariaLabel={pt ? 'Comparar assistentes por' : 'Compare assistants by'}
        />
      </div>
      {rows.length === 0 && (
        <p style={{ margin: 0, fontSize: 13, color: 'var(--text-tertiary)' }}>{pt ? 'Nada registrado neste período.' : 'Nothing recorded in this period.'}</p>
      )}
      <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: isMobile ? 14 : 10 }}>
        {rows.map((r, i) => {
          const color = HARNESS_COLORS[r.harness as SurfaceHarnessId] ?? 'var(--text-tertiary)'
          const lead = i === 0
          const mark = lead ? 28 : 22
          const share = (r[metric] / total) * 100
          const name = (
            <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: lead ? 700 : 500, color: 'var(--text-primary)', width: isMobile ? undefined : 112, flexShrink: 0 }}>
              {HARNESS_LABELS[r.harness as SurfaceHarnessId] ?? r.harness}
              {lead && <Crown size={13} style={{ color: 'var(--anthropic-orange)' }} aria-label={pt ? 'na frente' : 'in front'} />}
            </span>
          )
          const figure = (
            <span style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'flex-end', gap: 8, width: isMobile ? undefined : 132, flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>
              <strong style={{ fontSize: lead ? 18 : 13, fontWeight: 700, color: 'var(--text-primary)' }}>{show(r[metric])}</strong>
              <span style={{ fontSize: 11, color: 'var(--text-tertiary)', width: 34, textAlign: 'right' }}>{share < 1 ? '<1' : nInt(share, lang)}%</span>
            </span>
          )
          const lane = (
            <span style={{ position: 'relative', flex: 1, height: mark, borderRadius: 20, background: 'var(--bg-elevated)', minWidth: 0 }}>
              <span className="ag-race-lane" style={{
                position: 'absolute', top: 0, bottom: 0, left: 0, borderRadius: 20,
                width: grown ? `max(${mark}px, ${(r[metric] / max) * 100}%)` : mark,
                background: `color-mix(in srgb, ${color} ${lead ? 45 : 30}%, transparent)`,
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
