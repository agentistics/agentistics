/** Where the work went on the board: the tasks with most deliveries in the period. */
import { nInt, type OverviewScope } from '../../lib/overviewScope'

export function DeliveredByTask({ scope, lang }: { scope: OverviewScope; lang: 'pt' | 'en' }) {
  const pt = lang === 'pt'
  const note = (text: string) => <p style={{ margin: 0, fontSize: 13, color: 'var(--text-tertiary)' }}>{text}</p>
  if (scope.deliveries === null) return note(pt ? 'Carregando as entregas…' : 'Loading the deliveries…')
  if (!scope.delivered) return note(pt ? 'O quadro não respondeu.' : 'The board did not answer.')
  const rows = scope.delivered.byTask.slice(0, 6)
  if (rows.length === 0) return note(pt ? 'Nenhuma entrega concluída neste período.' : 'Nothing delivered in this period.')
  const max = rows[0]!.count
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {rows.map(t => (
        <div key={t.task} title={t.task} style={{ display: 'flex', flexDirection: 'column', gap: 5, padding: '8px 10px', background: 'var(--bg-elevated)', borderRadius: 8, border: '1px solid var(--border-subtle)', minWidth: 0 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 12 }}>
            <span style={{ fontWeight: 600, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.task}</span>
            <span style={{ color: 'var(--text-secondary)', fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>{nInt(t.count, lang)}</span>
          </div>
          <div style={{ height: 2, background: 'var(--bg-card)', borderRadius: 1 }}>
            <div style={{ height: '100%', width: `${(t.count / max) * 100}%`, borderRadius: 1, background: 'var(--accent-green)' }} />
          </div>
        </div>
      ))}
    </div>
  )
}
