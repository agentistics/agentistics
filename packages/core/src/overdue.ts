/**
 * overdue.ts — PURE. When is a task or subtask OVERDUE, and what may be done about its date.
 *
 * Owner, 2026-12-05: "when tasks on the calendar are late, nothing happens, absolutely nothing — the delivery will slip
 * by and stay late forever." The calendar already DREW a late piece (`deliveryCalendar.ts`); nothing REACTED. This is the
 * ONE rule the server's sweep, the refusal on a date edit, the board's badge and the calendar all read, so they cannot
 * disagree:
 *  - a passed day somebody TYPED is `late`;
 *  - a passed day the server ESTIMATED (`dueEstimated`) is `estimated` — "estimate passed": it still reacts (somebody has
 *    to re-estimate) but it is not called late and never wears the danger colour;
 *  - a closed, parked or delivered-and-waiting piece (and a piece of such a task) is neither.
 *
 * The day is the OWNER's (America/Sao_Paulo, via `brtDay`), the same clock the calendar uses. A due day is overdue from
 * the NEXT day on; one carrying a time (`T`) is overdue the instant it passes.
 */
import { brtDay } from './brtDay'

/** A piece in one of these is not late: delivered, waiting on the owner's validation, dropped or parked. */
export const OVERDUE_EXEMPT_STATUSES: ReadonlySet<string> = new Set(['done', 'in_review', 'abandoned', 'ideias_adiado'])

export type OverdueKind = 'late' | 'estimated'

export interface OverdueSubject {
  dueDate?: string | undefined
  status: string
  /** The due day was estimated by the server, not typed. */
  dueEstimated?: boolean | undefined
  /** The status of the item's task, for a subtask: a piece of a closed task is not late. */
  parentStatus?: string | undefined
}

/** PURE: has this due day passed on the owner's clock? Says nothing about the status. */
export function dueDayPassed(dueDate: string | null | undefined, nowMs: number): boolean {
  const due = dueDate?.trim()
  if (!due) return false
  return due.includes('T') ? Date.parse(due) < nowMs : due < brtDay(nowMs)
}

/** PURE: what a passed due day means for this item now, and by how many calendar days; null = nothing is overdue. */
export function overdueStateOf(s: OverdueSubject, nowMs: number): { kind: OverdueKind; days: number } | null {
  if (OVERDUE_EXEMPT_STATUSES.has(s.status) || (s.parentStatus !== undefined && OVERDUE_EXEMPT_STATUSES.has(s.parentStatus))) return null
  if (!dueDayPassed(s.dueDate, nowMs)) return null
  const due = s.dueDate!.trim()
  const dueDay = due.includes('T') && Number.isFinite(Date.parse(due)) ? brtDay(Date.parse(due)) : due.slice(0, 10)
  const diff = Math.round((Date.parse(`${brtDay(nowMs)}T00:00:00Z`) - Date.parse(`${dueDay}T00:00:00Z`)) / 86_400_000)
  return { kind: s.dueEstimated === true ? 'estimated' : 'late', days: Number.isFinite(diff) && diff > 0 ? diff : 1 }
}

/** PURE: how many calendar days (owner's clock) the due day is behind today; 0 = not overdue. */
export function overdueDays(s: OverdueSubject, nowMs: number): number { return overdueStateOf(s, nowMs)?.days ?? 0 }

export function isOverdue(s: OverdueSubject, nowMs: number): boolean { return overdueStateOf(s, nowMs) !== null }

/** The refusal code both doors (REST and MCP) answer with. */
export const OVERDUE_NEEDS_REASON = 'overdue_needs_reason'

/** The sentence that goes with the refusal, in both languages: it says what to send. */
export const OVERDUE_NEEDS_REASON_TEXT: { en: string; pt: string } = {
  en: 'The due date of this item has passed: moving or clearing it needs a written `reason` (why the new date, or why none). Send `reason` with the new `dueDate`, or resume the work instead.',
  pt: 'O prazo deste item já passou: mudar ou apagar a data exige um motivo escrito em `reason` (por que a nova data, ou por que nenhuma). Envie `reason` junto com o novo `dueDate`, ou retome o trabalho.',
}

/**
 * PURE: does this date edit have to carry a reason? Only an edit of the due date of an item that is overdue NOW, to a
 * different value, with no (or blank) reason. Writing the same date back, or editing anything else, never does.
 */
export function dueChangeNeedsReason(
  current: OverdueSubject,
  next: { dueDate?: string | undefined; reason?: string | undefined },
  nowMs: number,
): boolean {
  if (next.dueDate === undefined) return false
  if (!isOverdue(current, nowMs)) return false
  if (next.dueDate.trim() === (current.dueDate ?? '').trim()) return false
  return !(next.reason ?? '').trim()
}
