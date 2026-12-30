/** The number the Overview opens with: hours the agents worked (an ESTIMATE, said so) and their curve. */
import { useState } from 'react'
import { ArrowDownRight, ArrowUpRight, Info } from 'lucide-react'
import { useIsMobile } from '../../hooks/useIsMobile'
import { dayShort, delta, nInt, type OverviewScope } from '../../lib/overviewScope'
import { ActivityChart } from '../ActivityChart'
import { Pill } from '../Pill'
import { SkeletonBlock } from '../StatCard'
import { useCountUp } from './motion'

/** "than in the 30 days before" — the window is said, so the percentage is never floating. */
export function beforeWords(days: number, lang: 'pt' | 'en'): string {
  if (lang === 'pt') return days === 1 ? 'que no dia anterior' : `que nos ${days} dias antes`
  return days === 1 ? 'than the day before' : `than in the ${days} days before`
}

export function changeWords(pct: number, days: number, lang: 'pt' | 'en'): string {
  const more = pct >= 0
  const word = lang === 'pt' ? (more ? 'mais' : 'menos') : (more ? 'more' : 'less')
  return `${nInt(Math.abs(pct), lang)}% ${word} ${beforeWords(days, lang)}`
}

export function HoursHero({ scope, lang, theme, loading }: {
  scope: OverviewScope; lang: 'pt' | 'en'; theme: 'dark' | 'light'; loading: boolean
}) {
  const pt = lang === 'pt'
  const isMobile = useIsMobile()
  const [explain, setExplain] = useState(false)
  const shown = useCountUp(loading ? 0 : scope.hours)
  const pct = scope.prev ? delta(scope.hours, scope.prev.hours) : null
  const unit = pt ? 'horas' : 'hours'
  const measured = scope.hours > 0
  const facts: [string, string][] = !measured ? [] : [
    ...(scope.hours >= 48 ? [[`${nInt(scope.hours / 24, lang)} ${pt ? 'dias' : 'days'}`,
      pt ? 'de trabalho seguidos, se fosse um agente só' : 'of work end to end, as a single agent'] as [string, string]] : []),
    [`${nInt(scope.best.value, lang)} h`, `${pt ? 'no melhor dia, ' : 'on the best day, '}${dayShort(scope.best.date, lang)}`],
    [`${nInt(scope.hours / Math.max(1, scope.days.length), lang)} h`, pt ? 'por dia, em média' : 'a day, on average'],
  ]
  const Arrow = (pct ?? 0) >= 0 ? ArrowUpRight : ArrowDownRight

  return (
    <section data-testid="hours-hero" data-flash-id="hours-hero" aria-busy={loading || undefined} style={{
      background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 'var(--radius-lg)',
      padding: isMobile ? '20px 14px 12px' : '28px 28px 16px', minWidth: 0,
    }}>
      <div style={{ display: 'flex', gap: isMobile ? 20 : 32, flexWrap: 'wrap', alignItems: 'flex-end', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, alignItems: 'flex-start', minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <h2 style={{ margin: 0, fontSize: 12, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--text-tertiary)' }}>
              {pt ? 'Seus agentes trabalharam' : 'Your agents worked'}
            </h2>
            <button type="button" className="ag-tap-icon" aria-expanded={explain} onClick={() => setExplain(v => !v)}
              aria-label={pt ? 'Como as horas são estimadas' : 'How the hours are estimated'}
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: 18, height: 18, padding: 0, border: 'none', background: 'transparent', color: 'var(--text-tertiary)', cursor: 'pointer' }}>
              <Info size={13} />
            </button>
          </div>
          {loading ? <SkeletonBlock width="220px" height={isMobile ? 64 : 92} /> : (
            <div style={{ display: 'flex', alignItems: 'baseline', gap: isMobile ? 8 : 12, flexWrap: 'wrap' }}>
              <span data-testid="hours-value" aria-label={measured ? `${nInt(scope.hours, lang)} ${unit}` : undefined} style={{
                fontSize: isMobile ? 64 : 92, fontWeight: 700, lineHeight: 1, letterSpacing: '-0.035em',
                color: 'var(--text-primary)', fontVariantNumeric: 'tabular-nums',
              }}>{measured ? nInt(shown, lang) : '—'}</span>
              {measured && <span style={{ fontSize: isMobile ? 20 : 26, fontWeight: 600, color: 'var(--text-secondary)' }}>{unit}</span>}
            </div>
          )}
          {!loading && pct !== null && (
            <Pill tone={pct >= 0 ? 'ok' : 'muted'}><Arrow size={12} />{changeWords(pct, scope.prev!.days, lang)}</Pill>
          )}
          {!loading && !measured && (
            <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              {pt ? 'Nenhum tempo ativo registrado neste período.' : 'No active time recorded in this period.'}
            </span>
          )}
        </div>
        {!loading && (
          <dl style={{ margin: 0, display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
            {facts.map(([v, text]) => (
              <div key={text} style={{ display: 'grid', gridTemplateColumns: '88px minmax(0, 1fr)', gap: 12, alignItems: 'baseline' }}>
                <dt style={{ fontSize: 18, fontWeight: 700, color: 'var(--text-primary)', fontVariantNumeric: 'tabular-nums', textAlign: isMobile ? 'left' : 'right' }}>{v}</dt>
                <dd style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)', maxWidth: 210, lineHeight: 1.4 }}>{text}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
      {explain && (
        <p data-testid="hours-explained" style={{ margin: '14px 0 0', maxWidth: 640, fontSize: 12, lineHeight: 1.5, color: 'var(--text-secondary)' }}>
          {pt
            ? 'É uma estimativa, não uma medida exata. O app guarda o tempo ativo da sessão inteira, não por dia: aqui esse tempo é dividido pelos dias conforme as mensagens, e cada dia vai no máximo até as horas em que houve atividade. Sessões ao mesmo tempo somam, por isso um dia pode passar de 24 h. Sessões sem tempo ativo registrado ficam de fora.'
            : 'This is an estimate, not an exact measurement. The app records a session’s active time as a whole, not per day: it is shared across the days by messages, and a day counts no more than the hours it had activity in. Sessions running at the same time add up, so a day can exceed 24 h. Sessions with no recorded active time are left out.'}
        </p>
      )}
      <div style={{ marginTop: 22, minHeight: 170 }}>
        {loading ? <SkeletonBlock width="100%" height={170} /> : (
          <ActivityChart data={scope.hoursByDay} theme={theme} lang={lang} height={170} forcedMetric="value" hideControls
            metricLabels={{ value: pt ? 'Horas de trabalho dos agentes, por dia (estimativa)' : 'Agent working hours a day (estimate)' }} />
        )}
      </div>
    </section>
  )
}
