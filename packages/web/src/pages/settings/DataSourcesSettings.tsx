import { useState } from 'react'
import { useOutletContext } from 'react-router-dom'
import { Home, Eye, Ban } from 'lucide-react'
import type { AppContext } from '../../lib/app-context'
import { HARNESS_LABELS } from '../../lib/harness'
import { useIsMobile } from '../../hooks/useIsMobile'
import { HarnessMark } from '../../components/sessions/HarnessMark'
import { Pill } from '../../components/Pill'
import { MetricNote } from '../../components/MetricNote'
import { RecordCard, SectionHeader } from './primitives'
import {
  COVERAGE_METRICS, METRIC_LABELS, STATE_LABELS, conversationsLabel, coverageRows, coverageWhy, freshness,
  type CoverageRow, type CoverageState,
} from '../../lib/dataCoverage'

const STATE_STYLE: Record<CoverageState, { glyph: string; color: string; bg: string }> = {
  measured: { glyph: '✓', color: 'var(--accent-green)', bg: 'color-mix(in srgb, var(--accent-green) 14%, transparent)' },
  partial: { glyph: '◐', color: 'var(--accent-amber)', bg: 'color-mix(in srgb, var(--accent-amber) 16%, transparent)' },
  unavailable: { glyph: '–', color: 'var(--text-tertiary)', bg: 'var(--bg-elevated)' },
}

/** One cell. A button, so a tap on a phone and the keyboard reach the reason the same way hover does. */
function StateDot({ state, label, why, size = 22, onShow }: {
  state: CoverageState; label: string; why: string; size?: number
  onShow: (text: string, el: HTMLElement) => void
}) {
  const s = STATE_STYLE[state]
  return (
    <button
      type="button"
      className="ag-tap-icon"
      title={why}
      aria-label={`${label}: ${why}`}
      data-state={state}
      onClick={e => onShow(why, e.currentTarget)}
      onMouseEnter={e => onShow(why, e.currentTarget)}
      onFocus={e => onShow(why, e.currentTarget)}
      style={{
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: size, height: size,
        borderRadius: '50%', border: 'none', padding: 0, cursor: 'help', fontFamily: 'inherit',
        fontSize: size > 18 ? 12 : 9, fontWeight: 800, color: s.color, background: s.bg,
      }}
    >{s.glyph}</button>
  )
}

function Guarantee({ icon, title, text }: { icon: React.ReactNode; title: string; text: string }) {
  return (
    <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start', padding: '14px 16px', border: '1px solid var(--border)', borderRadius: 'var(--radius-lg)', background: 'var(--bg-card)' }}>
      <span style={{ width: 30, height: 30, borderRadius: 8, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--accent-green)', background: 'color-mix(in srgb, var(--accent-green) 14%, transparent)' }}>{icon}</span>
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 2 }}>{title}</div>
        <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5 }}>{text}</div>
      </div>
    </div>
  )
}

export default function DataSourcesSettings() {
  const ctx = useOutletContext<AppContext>()
  const lang: 'pt' | 'en' = ctx.lang === 'pt' ? 'pt' : 'en'
  const pt = lang === 'pt'
  const isMobile = useIsMobile()
  const rows = coverageRows(ctx.data.sessions ?? [], ctx.data.harnesses)
  const withData = rows.filter(r => r.conversations > 0 || ctx.data.harnesses.includes(r.harness)).length
  const now = Date.now()
  const [tip, setTip] = useState<{ text: string; left: number; top: number } | null>(null)
  const show = (text: string, el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    const width = typeof window === 'undefined' ? 1280 : window.innerWidth
    setTip({ text, left: Math.max(8, Math.min(r.left, width - 276)), top: r.bottom + 6 })
  }

  const who = (r: CoverageRow) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
      <HarnessMark harness={r.harness} size={26} />
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>{HARNESS_LABELS[r.harness]}</div>
        <Fresh r={r} lang={lang} now={now} />
      </div>
    </div>
  )

  return (
    <div onMouseLeave={() => setTip(null)}>
      <h2 style={{ fontSize: 18, fontWeight: 700, color: 'var(--text-primary)', margin: '0 0 6px' }}>{pt ? 'Dados e fontes' : 'Data & sources'}</h2>
      <p style={{ fontSize: 12.5, color: 'var(--text-tertiary)', lineHeight: 1.55, margin: '0 0 16px', maxWidth: 720 }}>
        {pt
          ? 'O que o agentistics mede de cada assistente e com que certeza. Tudo é calculado neste computador, a partir do que os próprios assistentes registram.'
          : 'What agentistics measures from each assistant, and how sure it is. Everything is calculated on this computer, from what the assistants themselves record.'}
      </p>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10, marginBottom: 22 }}>
        <Guarantee icon={<Home size={15} />}
          title={pt ? 'Fica no seu computador' : 'Stays on your computer'}
          text={pt ? 'As métricas são calculadas aqui. Nada é enviado para fora sem você pedir.' : 'Metrics are calculated here. Nothing leaves without you asking.'} />
        <Guarantee icon={<Eye size={15} />}
          title={pt ? 'Só leitura' : 'Read-only'}
          text={pt ? 'Lemos o que cada assistente já registra. Nunca alteramos as conversas deles.' : 'We read what each assistant already records. We never change their conversations.'} />
        <Guarantee icon={<Ban size={15} />}
          title={pt ? 'Sem número inventado' : 'No invented numbers'}
          text={pt ? 'Se um assistente não informa algo, você vê “não disponível” — nunca um zero.' : 'If an assistant does not report something you see “not available” — never a zero.'} />
      </div>

      <SectionHeader label={`${pt ? 'O que medimos' : 'What we measure'} · ${pt ? `${withData} ${withData === 1 ? 'assistente' : 'assistentes'} com dados` : `${withData} ${withData === 1 ? 'assistant' : 'assistants'} with data`}`} />

      {isMobile ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }} data-testid="coverage-cards">
          {rows.map(r => (
            <RecordCard
              key={r.harness}
              title={<span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}><HarnessMark harness={r.harness} size={26} />{HARNESS_LABELS[r.harness]}</span>}
              subtitle={<Fresh r={r} lang={lang} now={now} />}
              badge={r.measured === COVERAGE_METRICS.length
                ? <Pill tone="ok">{pt ? 'completo' : 'complete'}</Pill>
                : <Pill tone="muted">{pt ? `${r.measured} de ${COVERAGE_METRICS.length}` : `${r.measured} of ${COVERAGE_METRICS.length}`}</Pill>}
              wrapTitle
              fields={[]}
            >
              <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px 14px' }}>
                {r.cells.map(c => {
                  const label = METRIC_LABELS[c.metric][lang]
                  return (
                    <li key={c.metric} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-secondary)' }}>
                      <StateDot state={c.state} size={16} label={`${HARNESS_LABELS[r.harness]} · ${label} · ${STATE_LABELS[c.state][lang]}`} why={coverageWhy(c.state, c.metric, lang)} onShow={show} />
                      {label}
                    </li>
                  )
                })}
              </ul>
            </RecordCard>
          ))}
        </div>
      ) : (
        <div style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius-lg)', background: 'var(--bg-card)', overflow: 'auto' }}>
          <table data-testid="coverage-matrix" style={{ width: '100%', borderCollapse: 'separate', borderSpacing: 0 }}>
            <thead>
              <tr>
                <th style={th(true)}>{pt ? 'Assistente' : 'Assistant'}</th>
                {COVERAGE_METRICS.map(m => <th key={m} style={th(false)}>{METRIC_LABELS[m][lang]}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.harness}>
                  <td style={td(true, i === rows.length - 1)}>{who(r)}</td>
                  {r.cells.map(c => (
                    <td key={c.metric} style={td(false, i === rows.length - 1)}>
                      <StateDot state={c.state} label={`${HARNESS_LABELS[r.harness]} · ${METRIC_LABELS[c.metric][lang]} · ${STATE_LABELS[c.state][lang]}`} why={coverageWhy(c.state, c.metric, lang)} onShow={show} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'center', margin: '10px 2px 0', fontSize: 11.5, color: 'var(--text-secondary)' }}>
        {(['measured', 'partial', 'unavailable'] as const).map(s => (
          <span key={s} style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
            <span aria-hidden style={{ ...dotBase, ...legendDot(s) }}>{STATE_STYLE[s].glyph}</span>
            {s === 'unavailable' ? (pt ? 'o assistente não informa' : 'the assistant does not report it') : STATE_LABELS[s][lang]}
          </span>
        ))}
        <span style={{ color: 'var(--text-tertiary)' }}>{pt ? 'Toque ou passe o mouse num item para ver o motivo.' : 'Tap or hover an item to see why.'}</span>
      </div>

      <div style={{ marginTop: 26 }}>
        <SectionHeader label={pt ? 'Como os custos são estimados' : 'How costs are estimated'} />
        <div style={{ padding: '14px 16px', border: '1px solid var(--border)', borderRadius: 'var(--radius-lg)', background: 'var(--bg-card)', color: 'var(--text-secondary)', fontSize: 12.5, lineHeight: 1.55 }}>
          {pt
            ? <>Custo = tokens de cada modelo × o preço de API daquele modelo. É o que o uso custaria pagando por token — não a sua fatura. Cadastre seu plano em <b style={{ color: 'var(--text-primary)' }}>Uso › Contas</b> para ver o custo real; a tarifa de cada modelo está em <b style={{ color: 'var(--text-primary)' }}>Ajustes › Preços</b>.</>
            : <>Cost = each model’s tokens × that model’s API price. It is what the usage would cost paying per token — not your bill. Register your plan in <b style={{ color: 'var(--text-primary)' }}>Usage › Accounts</b> to see the real cost; each model’s rate is in <b style={{ color: 'var(--text-primary)' }}>Settings › Pricing</b>.</>}
        </div>
        <MetricNote>{pt ? 'Um assistente sem conversas ainda aparece na lista e passa a ter números assim que o primeiro uso for lido.' : 'An assistant with no conversations yet is listed and gets numbers as soon as its first use is read.'}</MetricNote>
      </div>

      {tip && (
        <div role="tooltip" style={{
          position: 'fixed', zIndex: 90, left: tip.left, top: tip.top, maxWidth: 260, padding: '8px 10px', borderRadius: 8,
          background: 'var(--bg-elevated)', border: '1px solid var(--border-strong, var(--border))', fontSize: 12, color: 'var(--text-primary)',
          boxShadow: '0 6px 20px rgba(0,0,0,.25)', pointerEvents: 'none',
        }}>{tip.text}</div>
      )}
    </div>
  )
}

function Fresh({ r, lang, now }: { r: CoverageRow; lang: 'pt' | 'en'; now: number }) {
  const alive = r.lastDataMs !== null
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--text-tertiary)', flexWrap: 'wrap' }}>
      <span aria-hidden style={{ width: 7, height: 7, borderRadius: '50%', background: alive ? 'var(--accent-green)' : 'var(--text-tertiary)', flexShrink: 0 }} />
      <span>{freshness(r.lastDataMs, now, lang)}</span>
      {alive && <span style={{ whiteSpace: 'nowrap' }}>· {conversationsLabel(r.conversations, lang)}</span>}
    </div>
  )
}

const dotBase: React.CSSProperties = { display: 'inline-flex', width: 20, height: 20, borderRadius: '50%', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 800 }
const legendDot = (s: CoverageState): React.CSSProperties => ({ color: STATE_STYLE[s].color, background: STATE_STYLE[s].bg })

const th = (first: boolean): React.CSSProperties => ({
  padding: '10px 8px', paddingLeft: first ? 14 : 8, textAlign: first ? 'left' : 'center', fontSize: 10.5, fontWeight: 700,
  letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--text-tertiary)', background: 'var(--bg-secondary)',
  borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap',
})
const td = (first: boolean, last: boolean): React.CSSProperties => ({
  padding: '10px 8px', paddingLeft: first ? 14 : 8, textAlign: first ? 'left' : 'center',
  borderBottom: last ? 'none' : '1px solid var(--border)',
})
