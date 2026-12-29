import { localizeHealthIssue, type HealthIssue } from '@agentistics/core'
import { StaleAnswer } from './stale-note'

/**
 * The health warnings the owner sees in the dashboard, for an assistant: the same id, severity and
 * words, read through the same `localizeHealthIssue` the warnings panel uses, in both languages.
 * An assistant told "other devices cannot reach the app" must be able to read WHY and the guide.
 */
export interface HealthWarningView {
  id: string
  severity: HealthIssue['severity']
  en: ReturnType<typeof localizeHealthIssue>
  pt: ReturnType<typeof localizeHealthIssue>
}

export function healthWarningsOf(data: unknown): HealthWarningView[] {
  const issues = (data as { healthIssues?: unknown } | null)?.healthIssues
  if (!Array.isArray(issues)) return []
  return (issues as HealthIssue[])
    .filter(i => i && typeof i.id === 'string' && !i.auto_fixed)
    .map(i => ({ id: i.id, severity: i.severity, en: localizeHealthIssue(i, 'en'), pt: localizeHealthIssue(i, 'pt') }))
}

/** Adds `healthWarnings` to an object answer; any other answer is returned untouched. */
export function withHealthWarnings(answer: unknown, data: unknown): unknown {
  // A stale envelope keeps its shape (metrics in the first block, the note in its own): the field goes INSIDE it.
  if (answer instanceof StaleAnswer) return new StaleAnswer(withHealthWarnings(answer.value, data), answer.note)
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) return answer
  return { ...(answer as Record<string, unknown>), healthWarnings: healthWarningsOf(data) }
}
