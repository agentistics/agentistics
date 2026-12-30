/**
 * HomeLayout — the Home screen's frame: the greeting and the box on the page itself, then two columns.
 * "Needs you" gets the wide one, because titles are what a person reads there. On a phone it is one
 * column, in the order the answer is useful: who waits, what runs, what to pick up, how the day went.
 */
import type { ReactNode } from 'react'
import { ArrowRight } from 'lucide-react'
import { brandAsset } from '../../lib/brand'
import { StatTile } from '../StatTile'

export function HomeLayout({ isMobile, title, sentence, ask, needYou, now, resume, today }: {
  isMobile: boolean
  title: string
  sentence: string
  ask: ReactNode
  needYou: ReactNode
  now: ReactNode
  resume: ReactNode
  today: ReactNode
}) {
  const column = { display: 'flex', flexDirection: 'column', gap: isMobile ? 14 : 16, minWidth: 0 } as const
  return (
    <div data-home style={{ display: 'flex', flexDirection: 'column', gap: isMobile ? 24 : 32 }}>
      <header style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', width: '100%', maxWidth: 720, margin: '0 auto', paddingTop: isMobile ? 8 : 28 }}>
        <img src={brandAsset('/minimalistLogo.png')} alt="" style={{ width: 40, height: 40, objectFit: 'contain' }} />
        <h1 style={{ margin: '12px 0 0', fontSize: isMobile ? 22 : 28, fontWeight: 600, lineHeight: 1.25, color: 'var(--text-primary)', textWrap: 'balance' }}>{title}</h1>
        <p role="status" style={{ margin: '6px 0 20px', fontSize: 14, lineHeight: 1.5, color: 'var(--text-secondary)' }}>{sentence}</p>
        {ask}
      </header>
      {isMobile
        ? <div style={column}>{needYou}{now}{resume}{today}</div>
        : (
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 3fr) minmax(0, 2fr)', gap: 16, alignItems: 'start' }}>
            <div style={column}>{needYou}{resume}</div>
            <div style={column}>{now}{today}</div>
          </div>
        )}
    </div>
  )
}

export function HomeLink({ onClick, isMobile, children }: { onClick: () => void; isMobile: boolean; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} style={{
      display: 'inline-flex', alignItems: 'center', gap: 5, minHeight: isMobile ? 44 : 24, padding: 0, border: 'none', background: 'transparent',
      cursor: 'pointer', fontFamily: 'inherit', fontSize: 12, fontWeight: 600, color: 'var(--anthropic-orange)',
    }}>{children}<ArrowRight size={13} /></button>
  )
}

export function HomeEmpty({ children }: { children: ReactNode }) {
  return <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: 'var(--text-tertiary)' }}>{children}</p>
}

/** Today in three figures. `null` = not known yet, drawn as "…", never as 0; `delivered: 'none'` = this server cannot say. */
export function HomeToday({ pt, hours, sessions, delivered }: {
  pt: boolean
  hours: number | null
  sessions: number | null
  delivered: number | null | 'none'
}) {
  const n = (v: number | null) => (v === null ? '…' : Math.round(v).toLocaleString(pt ? 'pt-BR' : 'en-US'))
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
      <div style={{ gridColumn: '1 / -1', display: 'grid' }}>
        <StatTile accent label={pt ? 'horas somadas dos agentes' : 'agent hours, added up'} value={hours !== null && hours > 0 && hours < 1 ? (pt ? 'menos de 1' : 'under 1') : n(hours)}
          title={pt ? 'Estimativa. Agentes que trabalham ao mesmo tempo somam, então o dia pode passar de 24 horas.' : 'An estimate. Agents working at the same time add up, so a day can pass 24 hours.'} />
      </div>
      <StatTile label={pt ? 'sessões' : 'sessions'} value={n(sessions)} />
      {delivered !== 'none' && <StatTile label={pt ? 'tarefas concluídas' : 'tasks finished'} value={n(delivered)} />}
    </div>
  )
}
