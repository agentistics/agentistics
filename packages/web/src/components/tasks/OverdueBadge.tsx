/**
 * OverdueBadge — the visible "this is late" mark on a task's due day (OVERDUE.REACAO). It shows until the date is moved with a
 * reason or the task is delivered; the rule (`overdueStateOf`) is core's, read by the sweep, the refusal and the calendar as
 * well. The board's own pill, in two tones: danger for a typed day that passed, warning for an ESTIMATE that passed.
 */
import { overdueStateOf, type OverdueKind } from '@agentistics/core'
import { pill } from './board'

export const overdueTone = (kind: OverdueKind): string => (kind === 'estimated' ? 'var(--accent-amber)' : 'var(--accent-red)')

export function overdueLabelOf(kind: OverdueKind, lang: 'pt' | 'en', days?: number): string {
  const word = kind === 'estimated'
    ? (lang === 'pt' ? 'Estimativa vencida' : 'Estimate passed')
    : (lang === 'pt' ? 'Atrasada' : 'Overdue')
  return days === undefined ? word : `${word} · ${days} d`
}

export function overdueTitleOf(kind: OverdueKind, lang: 'pt' | 'en'): string {
  if (kind === 'estimated') {
    return lang === 'pt'
      ? 'A data estimada já passou: estime de novo com justificativa ou retome o trabalho.'
      : 'The estimated date has passed: re-estimate with a reason, or resume the work.'
  }
  return lang === 'pt'
    ? 'Prazo vencido: defina uma nova data com justificativa ou retome o trabalho.'
    : 'The due date has passed: set a new date with a reason, or resume the work.'
}

export function OverduePill({ kind, lang, days }: { kind: OverdueKind; lang: 'pt' | 'en'; days?: number | undefined }) {
  return (
    <span data-overdue-badge={kind} title={overdueTitleOf(kind, lang)} style={{ ...pill(overdueTone(kind)), fontWeight: 700 }}>
      {overdueLabelOf(kind, lang, days)}
    </span>
  )
}

export function OverdueBadge({ dueDate, status, dueEstimated, nowMs, lang }: {
  dueDate: string | undefined; status: string; dueEstimated?: boolean | undefined; nowMs: number; lang: 'pt' | 'en'
}) {
  const state = overdueStateOf({ dueDate, status, dueEstimated }, nowMs)
  return state ? <OverduePill kind={state.kind} days={state.days} lang={lang} /> : null
}
