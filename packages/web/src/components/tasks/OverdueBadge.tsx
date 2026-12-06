/**
 * OverdueBadge — the visible "this is late" mark on a task's due day (OVERDUE.REACAO). It shows until the date is moved with a
 * reason or the task is delivered; the rule (`overdueDays`) is core's, read by the sweep and the refusal as well.
 */
import { overdueDays } from '@agentistics/core'

export function overdueLabelOf(days: number, lang: 'pt' | 'en'): string {
  return lang === 'pt' ? `Atrasada · ${days} d` : `Overdue · ${days} d`
}

export function OverdueBadge({ dueDate, status, nowMs, lang }: { dueDate: string | undefined; status: string; nowMs: number; lang: 'pt' | 'en' }) {
  const days = overdueDays({ dueDate, status }, nowMs)
  if (days <= 0) return null
  return (
    <span
      data-overdue-badge
      title={lang === 'pt' ? `Prazo vencido há ${days} dia(s): defina uma nova data com justificativa ou retome o trabalho.` : `Due day passed ${days} day(s) ago: set a new date with a reason, or resume the work.`}
      style={{
        fontSize: 10, fontWeight: 700, whiteSpace: 'nowrap', padding: '1px 6px', borderRadius: 999,
        color: 'var(--accent-red)', border: '1px solid var(--accent-red)',
      }}
    >{overdueLabelOf(days, lang)}</span>
  )
}
