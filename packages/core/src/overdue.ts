/**
 * overdue.ts — PURE. When is a task or subtask OVERDUE, and what may be done about its date.
 *
 * Owner, 2026-12-05: "when tasks on the calendar are late, nothing happens, absolutely nothing — the delivery will slip
 * by and stay late forever." The calendar already DREW a late piece (`deliveryCalendar.ts`); nothing REACTED. This is the
 * one rule the server's sweep, the refusal on a date edit and the board's badge all read, so they cannot disagree.
 *
 * The day is the OWNER's (`CAL_TZ`, America/Sao_Paulo, via `brtDay`), the same clock the calendar uses. A due day is
 * overdue from the NEXT day on; one carrying a time (`T`) is overdue the instant it passes.
 */
import { brtDay } from './deliveryCalendar'

/** A piece in one of these is not late: delivered, waiting on the owner's validation, dropped or parked. */
export const OVERDUE_EXEMPT_STATUSES: ReadonlySet<string> = new Set(['done', 'in_review', 'abandoned', 'ideias_adiado'])

export interface OverdueSubject { dueDate?: string | undefined; status: string }

/** PURE: how many calendar days (owner's clock) the due day is behind today; 0 = not overdue. */
export function overdueDays(s: OverdueSubject, nowMs: number): number {
  const due = s.dueDate?.trim()
  if (!due || OVERDUE_EXEMPT_STATUSES.has(s.status)) return 0
  const today = brtDay(nowMs)
  const passed = due.includes('T') ? Date.parse(due) < nowMs : due < today
  if (!passed) return 0
  const dueDay = due.includes('T') && Number.isFinite(Date.parse(due)) ? brtDay(Date.parse(due)) : due.slice(0, 10)
  const diff = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${dueDay}T00:00:00Z`)) / 86_400_000)
  return Number.isFinite(diff) && diff > 0 ? diff : 1
}

export function isOverdue(s: OverdueSubject, nowMs: number): boolean { return overdueDays(s, nowMs) > 0 }

/** The refusal code both doors (REST and MCP) answer with. */
export const OVERDUE_NEEDS_REASON = 'overdue_needs_reason'

/** The sentence that goes with the refusal: it says what to send, in the caller's language-neutral form. */
export const OVERDUE_NEEDS_REASON_MESSAGE =
  'This item is overdue: moving or clearing its due date needs a written `reason` (why the new date, or why none). Send `reason` with the new `dueDate`, or resume the work instead.'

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
