/**
 * overdue-reaction.ts — a task or subtask whose due day PASSED is reacted to, once per item per day (OVERDUE.REACAO).
 *
 * Owner, 2026-12-05: "when tasks on the calendar are late, nothing happens, absolutely nothing". The calendar drew a late
 * piece and nobody was told. This sweep finds every open task/subtask with `dueDate` before today (the OWNER's clock, `brtDay`)
 * and, ONCE PER ITEM PER DAY:
 *  - messages the task's live LEADER, who must either set a NEW due day with a written `reason` or resume the work;
 *  - with no live leader, rings the OWNER's bell instead (a reaction must reach somebody);
 *  - records it on the item: a comment and an `overdue` activity entry.
 * The mark (`overdueNotice.day`) lives on the item itself, written through the board's own door, so a restart never repeats a
 * reaction and this feature adds no file and no writer. Delivery comes BEFORE the mark: a failed delivery is retried next sweep.
 * It repeats the next day for as long as the item stays overdue — the delay is visible until somebody moves the date with a
 * reason or delivers.
 *
 * This module does no IO: the planner is pure and `sweepOverdue` acts through what it is handed (wiring: `retire-runner.ts`).
 */
import { OVERDUE_EXEMPT_STATUSES, brtDay, isOverdue, overdueDays } from '@agentistics/core'

/** The sweep rides the hub's poll; it judges at most this often. */
export const OVERDUE_SWEEP_EVERY_MS = 10 * 60_000

export interface OverdueItem {
  kind: 'task' | 'subtask'
  id: string
  taskId: string
  title: string
  taskTitle: string
  dueDate: string
  status: string
  /** The status of the item's task (a subtask of a closed task is not late). */
  taskStatus: string
  /** The day this item was last reacted to. */
  noticeDay?: string | undefined
}

export interface OverdueReaction extends OverdueItem {
  /** Whole days the due day is behind today. */
  daysLate: number
  /** The owner's-clock day this reaction is for. */
  day: string
}

/** PURE: the items to react to NOW: overdue, open, and not already reacted to today. */
export function planOverdue(o: { items: readonly OverdueItem[]; now: number }): OverdueReaction[] {
  const day = brtDay(o.now)
  const out: OverdueReaction[] = []
  for (const i of o.items) {
    if (i.noticeDay === day) continue
    if (i.kind === 'subtask' && OVERDUE_EXEMPT_STATUSES.has(i.taskStatus)) continue
    if (!isOverdue(i, o.now)) continue
    out.push({ ...i, daysLate: overdueDays(i, o.now), day })
  }
  return out
}

/** The item as a person reads it. */
export function overdueLabel(r: OverdueReaction): string {
  return r.kind === 'subtask' ? `${r.taskTitle} › ${r.title}` : r.title
}

/** PURE: what the task's live leader is told. It requires an answer: a new day with a reason, or resuming. */
export function leaderOverdueText(r: OverdueReaction): string {
  const ref = r.kind === 'subtask'
    ? `agentistics_task_subtask { ref: "${r.taskId}", id: "${r.id}", dueDate: "yyyy-mm-dd", reason: "…" }`
    : `agentistics_task_edit { ref: "${r.taskId}", dueDate: "yyyy-mm-dd", reason: "…" }`
  return [
    `[from agentistics · overdue · notice — action required]`,
    `"${overdueLabel(r)}" is ${r.daysLate} day${r.daysLate === 1 ? '' : 's'} overdue (due ${r.dueDate}).`,
    `You lead it: either (1) set a NEW due day with a written reason — ${ref} — or (2) resume the work and comment what is next. It stays marked overdue, and you are told again each day, until the date is moved with a reason or it is delivered.`,
  ].join('\n')
}

/** PURE: the comment left on the item (written once per day, so the history says how long it sat late). */
export function overdueCommentText(r: OverdueReaction, to: string): string {
  return `Overdue: due ${r.dueDate}, ${r.daysLate} day${r.daysLate === 1 ? '' : 's'} late. ${to === 'owner' ? 'No live leader: the owner was notified.' : 'The leader was asked for a new date with a reason, or to resume.'}`
}

export interface OverdueSweepDeps {
  now: number
  /** `null` = the board could not be read: nothing is decided. */
  items: readonly OverdueItem[] | null
  /** The task's live leader (a session id), if any. */
  leaderOf(taskId: string): Promise<string | undefined>
  /** Message that leader; `false` = not delivered. */
  messageLeader(leaderId: string, text: string): Promise<boolean>
  /** The owner's bell (informational). */
  notifyOwner(r: OverdueReaction): Promise<unknown>
  /** Leave the comment and the `overdue` activity entry on the item. */
  record(r: OverdueReaction, to: string): Promise<unknown>
  /** Stamp the item's per-day mark. */
  mark(r: OverdueReaction): Promise<unknown>
}

let sweeping = false

/** Sweep once. Single flight per process; never throws. Returns what was done (`to` = leader id or `owner`). */
export async function sweepOverdue(d: OverdueSweepDeps): Promise<Array<{ reaction: OverdueReaction; to: string }> | null> {
  if (sweeping || d.items === null) return null
  sweeping = true
  const done: Array<{ reaction: OverdueReaction; to: string }> = []
  try {
    for (const r of planOverdue({ items: d.items, now: d.now })) {
      try {
        let to: string | null = null
        const leader = await d.leaderOf(r.taskId).catch(() => undefined)
        if (leader && await d.messageLeader(leader, leaderOverdueText(r)).catch(() => false)) to = leader
        if (!to) {
          try { await d.notifyOwner(r); to = 'owner' } catch { /* retried next sweep */ }
        }
        if (!to) continue
        await d.record(r, to).catch(() => {})
        await d.mark(r)
        done.push({ reaction: r, to })
      } catch { /* one item never stops the rest */ }
    }
    return done
  } catch { return null } finally { sweeping = false }
}

export interface OverdueListed { kind: 'task' | 'subtask'; id: string; taskId: string; title: string; taskTitle: string; dueDate: string; status: string; daysLate: number }

/** PURE: every item that is overdue now (reacted to or not), most late first — what `?overdue=1` and the MCP filter return. */
export function overdueListing(items: readonly OverdueItem[], now: number): OverdueListed[] {
  const out: OverdueListed[] = []
  for (const i of items) {
    if (i.kind === 'subtask' && OVERDUE_EXEMPT_STATUSES.has(i.taskStatus)) continue
    if (!isOverdue(i, now)) continue
    out.push({ kind: i.kind, id: i.id, taskId: i.taskId, title: i.title, taskTitle: i.taskTitle, dueDate: i.dueDate, status: i.status, daysLate: overdueDays(i, now) })
  }
  return out.sort((a, b) => b.daysLate - a.daysLate || a.id.localeCompare(b.id))
}
